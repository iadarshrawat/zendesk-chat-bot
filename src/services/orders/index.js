import axios from 'axios';
import { logStage, safeErrorMetadata } from '../../common/utils/timingLogger/index.js';
import { getResponseBudget } from '../../common/utils/responseBudget/index.js';
import { customerMessages } from '../../lib/message/index.js';
import {
  MAX_ORDER_ASKS,
  MAX_ORDER_LOOKUPS,
  ORDER_CONTEXT_TURNS,
  asksForOrderNumber,
  carrierTracking,
  correctsOrderReference,
  isOrderStatusQuestion,
  isTrackingNumberMessage,
  isTrackingShape,
  lacksOrderNumber,
  normalizeOrder,
  orderReferenceCandidates,
  parseOrderFeed
} from '../../common/messaging/orders/index.js';

// The shipment feed is a small CSV export (PO, Tracking, Carrier) that the ERP
// regenerates every few hours. Keep the last good copy in memory, refresh it
// in the background, and never make a customer wait for a refresh that already
// has usable data.
const MAX_FEED_BYTES = 20 * 1024 * 1024;
const MAX_STALE_MS = 24 * 60 * 60 * 1000;
const FIRST_LOAD_TIMEOUT_MS = 5_000;
const BACKGROUND_TIMEOUT_MS = 30_000;
const RETRY_BACKOFF_MS = 5 * 60 * 1000;
const MAX_LISTED_SHIPMENTS = 10;
const MAX_TRACKING_BUTTONS = 3;

let snapshot = null;
let refreshing = null;
let lastAttemptAt = 0;

/** The configured HTTPS feed URL, or '' when order lookup is disabled. */
export function orderFeedUrl() {
  const value = process.env.ORDER_FEED_URL?.trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function orderFeedConfigured() {
  return Boolean(orderFeedUrl());
}

function refreshIntervalMs() {
  const minutes = Number(process.env.ORDER_FEED_REFRESH_MINUTES ?? 30);
  return Math.min(Math.max(Number.isFinite(minutes) ? minutes : 30, 5), 720) * 60_000;
}

async function downloadFeed(url, timeoutMs) {
  const response = await axios.get(url, {
    timeout: timeoutMs,
    responseType: 'text',
    transformResponse: [data => data],
    maxContentLength: MAX_FEED_BYTES,
    maxRedirects: 3,
    headers: { Accept: 'text/csv, text/plain;q=0.9' },
    validateStatus: status => status === 200
  });
  if (typeof response.data !== 'string') throw new Error('Order feed returned no text');
  return response.data;
}

/**
 * Download and index the feed once; concurrent callers share the same request.
 * A failed or malformed download keeps the previous snapshot.
 * @param {Object} options - timeoutMs and an injectable fetchFeed(url, timeoutMs) for tests.
 * @returns {Promise<Object>} The new snapshot.
 */
export function refreshOrderFeed({ timeoutMs = BACKGROUND_TIMEOUT_MS, fetchFeed = downloadFeed } = {}) {
  if (refreshing) return refreshing;
  lastAttemptAt = Date.now();
  refreshing = (async () => {
    const parsed = parseOrderFeed(await fetchFeed(orderFeedUrl(), timeoutMs));
    if (!parsed.rows) throw Object.assign(new Error('Order feed has no shipment rows'), { code: 'ORDER_FEED_EMPTY' });
    snapshot = { orders: parsed.orders, tracking: parsed.tracking, rows: parsed.rows, loadedAt: Date.now() };
    logStage('orders.feed_refreshed', { outcome: 'loaded', entries: parsed.rows });
    return snapshot;
  })()
    .catch(error => {
      logStage('orders.feed_refresh_failed', safeErrorMetadata(error));
      throw error;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Load the feed at startup so the first customer question does not wait for it. */
export function warmOrderFeed() {
  if (process.env.ORDER_FEED_URL?.trim() && !orderFeedConfigured()) {
    console.warn('ORDER_FEED_URL must be an HTTPS URL; order tracking lookup is disabled.');
    return;
  }
  if (orderFeedConfigured()) refreshOrderFeed().catch(() => {});
}

/** Test hook: forget the cached feed. */
export function resetOrderFeed() {
  snapshot = null;
  refreshing = null;
  lastAttemptAt = 0;
}

function waitAtMost(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise.catch(() => null),
    new Promise(resolve => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    })
  ]).finally(() => clearTimeout(timer));
}

/**
 * Find shipments for the first candidate order number present in the feed.
 * @param {string[]} references - Normalized candidate order keys.
 * @returns {Promise<Object>} { status: 'found', reference, shipments } | { status: 'not_found', reference } | { status: 'unavailable' }.
 */
export async function lookupOrder(references) {
  if (!orderFeedConfigured() || !references.length) return { status: 'unavailable' };
  if (!snapshot) {
    const remaining = getResponseBudget()?.remaining?.() ?? FIRST_LOAD_TIMEOUT_MS;
    await waitAtMost(refreshOrderFeed({ timeoutMs: FIRST_LOAD_TIMEOUT_MS }), Math.max(250, Math.min(FIRST_LOAD_TIMEOUT_MS, remaining)));
  } else if (Date.now() - snapshot.loadedAt > refreshIntervalMs() && Date.now() - lastAttemptAt > RETRY_BACKOFF_MS) {
    // Answer from the current copy; the refreshed one serves the next question.
    refreshOrderFeed().catch(() => {});
  }
  if (!snapshot || Date.now() - snapshot.loadedAt > MAX_STALE_MS) return { status: 'unavailable' };
  for (const reference of references) {
    const entry = snapshot.orders.get(reference) || snapshot.tracking.get(reference);
    if (entry) return { status: 'found', reference: entry.reference, shipments: entry.shipments };
  }
  return { status: 'not_found', reference: references[0] };
}

function foundReply(found) {
  const shipments = found.shipments.slice(0, MAX_LISTED_SHIPMENTS);
  const tracked = shipments.map(item => ({ ...item, ...carrierTracking(item.carrier, item.tracking) }));
  const trackingLinks = tracked.filter(item => item.url).slice(0, MAX_TRACKING_BUTTONS).map(item => ({
    text: `Track ${item.name} …${item.tracking.slice(-4)}`,
    uri: item.url
  }));
  const lines = tracked.map(item => `- ${item.name}: ${item.tracking}`);
  return {
    reply: customerMessages.orderFound(found.reference, lines, { buttons: trackingLinks.length, total: shipments.length }),
    trackingLinks
  };
}

/**
 * Answer an order-status turn from the shipment feed, or return null for ordinary turns.
 * Asks for the order number when it is missing, offers our support team when the
 * order cannot be found, and limits lookups per conversation against number guessing.
 * @param {Object} input - Customer text and the saved conversation state.
 * @param {Object} dependencies - Injectable lookup for tests.
 * @returns {Promise<Object|null>} { state, result } where result is null when normal handling should continue.
 */
export async function prepareOrderReply({ text, state = {} }, { lookup = lookupOrder } = {}) {
  if (!orderFeedConfigured()) return null;
  const order = normalizeOrder(state.order);
  // Right after we asked for a number or showed an order, a lone number or
  // "that's not my order" continues the order conversation.
  const inContext = order.awaiting || order.recent > 0;
  const asking = isOrderStatusQuestion(text) || isTrackingNumberMessage(text);
  const references = orderReferenceCandidates(text, { awaiting: order.awaiting, recent: order.recent > 0 });
  const correcting = inContext && correctsOrderReference(text);
  const declined = order.awaiting && !references.length && lacksOrderNumber(text);
  if (!asking && !correcting && !declined && !(inContext && references.length)) {
    // The customer moved on; the order context fades so later numbers are not read as orders.
    return inContext
      ? { state: { ...state, order: { ...order, awaiting: false, recent: Math.max(0, order.recent - 1) } }, result: null }
      : null;
  }
  const reply = (next, result) => ({
    state: { ...state, order: { ...next, recent: ORDER_CONTEXT_TURNS } },
    result: { backendWorkflow: 'order_status', sourceLabels: [], informationNeeded: 'none', offerAgent: false, ...result }
  });

  if (!references.length) {
    if (declined || order.asks >= MAX_ORDER_ASKS) {
      return reply({ ...order, awaiting: false, asks: 0 }, { status: 'answered', reply: customerMessages.orderNumberUnavailable, offerAgent: true });
    }
    const question = correcting ? customerMessages.orderNumberCorrection
      : order.asks ? customerMessages.orderNumberRetry : customerMessages.orderNumberRequest;
    return reply({ ...order, awaiting: true, asks: order.asks + 1 },
      { status: 'clarify', reply: question, pendingQuestion: question, informationNeeded: 'customer' });
  }
  if (order.lookups >= MAX_ORDER_LOOKUPS) {
    logStage('orders.lookup', { outcome: 'limit' });
    return reply({ ...order, awaiting: false }, { status: 'answered', reply: customerMessages.orderLookupLimit, offerAgent: true });
  }

  const found = await lookup(references);
  logStage('orders.lookup', { outcome: found.status, found: found.status === 'found' });
  const next = { ...order, awaiting: false, asks: 0, lookups: order.lookups + 1 };
  if (found.status === 'found') {
    return reply({ ...next, notFound: 0 }, { status: 'answered', ...foundReply(found) });
  }
  if (found.status === 'not_found') {
    // Allow one corrected number; after that our support team takes over.
    const notFound = order.notFound + 1;
    const canRetry = notFound < 2;
    const kind = isTrackingShape(found.reference) ? 'tracking number' : 'order';
    return reply({ ...next, notFound, awaiting: canRetry },
      { status: 'answered', reply: customerMessages.orderNotFound(found.reference, canRetry, kind), offerAgent: true });
  }
  return reply({ ...order, awaiting: false }, { status: 'answered', reply: customerMessages.orderLookupUnavailable, offerAgent: true });
}

/**
 * When a generated reply asked for an order, PO or tracking number, read the next bare number as that answer.
 * @param {Object} state - Conversation state about to be saved.
 * @param {Object} result - The reply being sent.
 * @returns {Object} The state, marked as awaiting an order number when applicable.
 */
export function noteOrderNumberRequest(state, result) {
  if (!state || !orderFeedConfigured() || result?.backendWorkflow || !asksForOrderNumber(result?.reply)) return state;
  return { ...state, order: { ...normalizeOrder(state.order), awaiting: true } };
}
