// Order-status recognition, order-number extraction and the shipment feed
// format. Pure functions only; the feed download lives in services/orders.

export const MAX_ORDER_ASKS = 2;
export const MAX_ORDER_LOOKUPS = 5;
// For this many customer turns after an order reply, a lone number is read as a
// correction or another order ("sorry, it's 5533...") instead of a product question.
export const ORDER_CONTEXT_TURNS = 3;

const STATUS_PATTERNS = [
  // "where is my order", "track order INV123", "check on my package", "status of my PO"
  /\b(?:where(?:'s| is| are)?|status (?:of|on|for)|track(?:ing)?|trace|locate|check(?: on)?|update on)\b[^.?!\n]{0,30}\b(?:order|package|parcel|shipment|po(?!\s*box)|purchase order)\b/i,
  // "order status", "tracking number", "shipping update"
  /\b(?:order|shipping|shipment|delivery|package|tracking)\s+(?:status|update|info(?:rmation)?|number|details|tracking)\b/i,
  // "my package hasn't arrived", "our order is late"
  /\b(?:my|our|the)\s+(?:order|package|parcel|shipment)\b[^.?!\n]{0,60}\b(?:ship(?:ped)?|arriv\w*|deliver\w*|coming|status|track\w*|late|delayed|yet|received?|lost|on (?:the|its) way)\b/i,
  // "has my heater shipped", "was the order sent"
  /\b(?:has|have|did|was|is)\s+(?:my|our|the)\s+(?:order|package|parcel|shipment|item|heater|fan|product|unit)\s+(?:been\s+)?(?:ship(?:ped)?|sent|dispatched|go(?:ne)? out|left|on (?:the|its) way)\b/i,
  // "when will my order arrive", "how long until my heater is delivered"
  /\b(?:when|how long)\b[^.?!\n]{0,40}\b(?:my|our|the)\s+(?:order|package|parcel|shipment|item|heater|fan|product|unit)\b[^.?!\n]{0,30}\b(?:ship|arrive|be delivered|deliver|get here|come)\b/i,
  // "I haven't received my order"
  /\b(?:haven'?t|have not|didn'?t|did not|not yet|never)\s+(?:received|gotten|got|get)\s+(?:my|our|the)\s+(?:order|package|parcel|shipment)\b/i,
  // A labelled order number: "Order #1234", "PO#12345", "my order number is 12345678"
  /\b(?:po(?!\s*box)|p\.o\.|purchase order|order)\s*(?:number|no\.?|num|#)?\s*(?:is|:)?\s*#?\s*[a-z]{0,4}\d{3,}/i,
  // "1234 my order number"
  /^\s*#?[a-z]{0,4}\d[\d-]{2,}[a-z]?\s+(?:is\s+)?(?:my|the)\s+(?:order|po)\b/i,
  // "I want to know about my order", "question regarding my package", "help with my order"
  /\b(?:about|regarding|re|on|with)\s+(?:my|our|the|an?)\s+(?:order(?!\s+of\b)|package|parcel|shipment|delivery)\b/i,
  // "order inquiry", "shipping question"
  /\b(?:order|shipping|shipment|delivery|package|tracking)\s+(?:inquiry|enquiry|query|question)\b/i,
  // "did you ship my order", "when will I get my package"
  /\b(?:did|have|has)\s+(?:you|it|they)\s+(?:ship(?:ped)?|sen[dt])\s+(?:my|our|the)\s+(?:order|package|item)\b/i,
  /\bwhen\b[^.?!\n]{0,30}\b(?:get|receive|have)\s+(?:my|our|the)\s+(?:order|package|parcel|shipment)\b/i,
  // A bare "my order?" or "order tracking"
  /^\s*(?:my\s+|our\s+)?(?:orders?|package|parcel|shipment|tracking|order (?:tracking|status|info))\s*[?.!]*\s*$/i
];

const NOT_STATUS = [
  // Placing an order or buying parts is a different request.
  /\b(?:how (?:do|can|could) i|where (?:do|can|could) i|can i|could i|i (?:want|would like|'d like|need|am trying|'m trying) to|trying to|like to)\s+(?:place an? |make an? )?order\b/i,
  /\border (?:a|an|another|more|two|three|some|new|replacement|parts?|spare)\b/i,
  // Address changes and damaged or incomplete deliveries need a person or product help, not tracking.
  /\b(?:change|update|edit|correct|wrong)\b[^.?!\n]{0,40}\baddress\b|\bnew (?:address|residence)\b/i,
  /\b(?:damaged|broken|cracked|defective|wrong item|different (?:item|product)|not working|doesn'?t work|missing (?:a |an |the |its )?(?:parts?|pieces?|screws?|remote|cover|base|pole))\b/i
];

const REFERENCE_TOKEN = /(?<![a-z0-9-])#?([a-z]{0,4}\d[a-z0-9-]{2,36})(?![a-z0-9-])/gi;
// "order #", "PO number is", "tracking ids is this -", "tracking id:"
const REFERENCE_LABEL =
  /(?:\b(?:po|p\.o\.?|purchase order|order|invoice|inv|confirmation|tracking)\b(?:\s*(?:numbers?|no\.?|num|ids?|#))?(?:\s*(?:is|was|=|:|-|this|it|here))*\s*#?\s*|#\s*)$/i;
const REFERENCE_SUFFIX = /^\s*(?:is\s+)?(?:my|the)\s+(?:order|po|purchase order|tracking)\b/i;
// Words that carry no request of their own: apologies, corrections and acknowledgements.
const BARE_REPLY_FILLER = new RegExp(String.raw`\b(?:i|i'?m|am|very|so|really|sorry|apologies|my bad|oops|actually|correct(?:ion)?|right|wrong|` +
  String.raw`mistake|the|this|that|one|it'?s|its|it|was|here|is|my|order|tracking|ids?|numbers?|no|po|sure|ok(?:ay)?|yes|yeah|thanks?|` +
  String.raw`thank you|please)\b|[#:.,!\s=-]+`, 'gi');
// "that's not my order", "I gave you the wrong number"
const WRONG_REFERENCE = /\b(?:not|isn'?t|wasn'?t)\s+(?:my|the right|the correct|correct|right)\s+(?:order|package|tracking|number|one)\b|\bwrong\s+(?:order|number|tracking|package|one)\b|\b(?:gave|give|sent|typed|entered)\s+(?:you\s+)?(?:a\s+|the\s+)?wrong\b/i;
const PHONE_SHAPE = /^\d{3}[-.]\d{3}[-.]\d{4}$/;
// PO numbers in the feed start with a digit: 12345678, 123456789-A, 12-34567-89012, 3410.
const ORDER_SHAPE = /^\d[\d-]{2,}[a-z]?$/i;
// UPS 1Z..., USPS/FedEx long numeric labels and international postal IDs.
const TRACKING_SHAPE = /^(?:1Z[0-9A-Z]{16}|\d{12,34}|[A-Z]{2}\d{9}[A-Z]{2})$/i;
const NOT_AVAILABLE = /\b(?:don'?t|do not|didn'?t|did not|can'?t|cannot|no)\s+(?:know|have|remember|find|got|see)\b|\bno idea\b|\bnot sure\b|\blost (?:it|the (?:email|receipt))\b/i;

/**
 * Recognize a question about an order's shipping status or tracking.
 * @param {string} text - Customer message.
 * @returns {boolean} Whether the message asks where an order is.
 */
export function isOrderStatusQuestion(text) {
  const value = String(text || '').replace(/[’‘]/g, "'");
  return value.length <= 600 && STATUS_PATTERNS.some(pattern => pattern.test(value)) &&
    !NOT_STATUS.some(pattern => pattern.test(value));
}

/** Whether the customer says the order or number we used was wrong. */
export function correctsOrderReference(text) {
  return WRONG_REFERENCE.test(String(text || '').replace(/[’‘]/g, "'"));
}

/** Whether the customer says they cannot supply the order number. */
export function lacksOrderNumber(text) {
  return NOT_AVAILABLE.test(String(text || '').replace(/[’‘]/g, "'"));
}

/**
 * Normalize an order key so "#12345678", " 12345678 " and "12-345-678" style input compare consistently.
 * @param {string} value - Raw order or PO number.
 * @returns {string} Upper-case key without '#' or whitespace.
 */
export function orderKey(value) {
  return String(value || '').toUpperCase().replace(/[#\s]/g, '').trim();
}

function digitCount(value) {
  return (value.match(/\d/g) || []).length;
}

function numberTokens(value) {
  return [...value.matchAll(REFERENCE_TOKEN)].filter(match => {
    // Parts of dates ("10/09/2025") and phone numbers are never order numbers.
    const before = value[match.index - 1];
    const after = value[match.index + match[0].length];
    return digitCount(match[1]) >= 3 && before !== '/' && after !== '/' && !PHONE_SHAPE.test(match[1]);
  });
}

/** The one number in a message that contains nothing else but filler ("it's", "tracking number:"). */
function soleToken(value, tokens = numberTokens(value)) {
  return tokens.length === 1 && !value.replace(tokens[0][0], ' ').replace(BARE_REPLY_FILLER, '').trim() ? tokens[0][1] : null;
}

/**
 * Extract order numbers the customer actually supplied.
 * A number counts when it is labelled ("order #1234", "PO 5678", "1234 is my order")
 * or, after the bot asked for it, when the reply is essentially just that number.
 * Dates, phone numbers and model numbers in ordinary sentences are never guessed as orders.
 * @param {string} text - Customer message.
 * @param {Object} options - awaiting: whether the bot just asked for the order number.
 * @returns {string[]} Up to three normalized candidate keys.
 */
export function orderReferenceCandidates(text, { awaiting = false, recent = false } = {}) {
  const value = String(text || '').slice(0, 600);
  const candidates = [];
  const add = token => {
    const key = orderKey(token);
    if (key && !candidates.includes(key)) candidates.push(key);
    // "INV123456" or "PO12345678": the feed may store only the digits.
    const digits = key.replace(/^[A-Z]{1,4}(?=\d)/, '');
    if (digits !== key && !candidates.includes(digits)) candidates.push(digits);
  };
  const tokens = numberTokens(value);
  const sole = soleToken(value, tokens);
  // A message that is just a carrier tracking number is a lookup even when we did not ask.
  // Right after an order reply, a lone order-shaped number ("sorry, it's 5533...") is too;
  // a model number such as "CZ230ER" is not.
  const bareReply = Boolean(sole) && (awaiting || TRACKING_SHAPE.test(sole) || (recent && ORDER_SHAPE.test(sole)));
  for (const match of tokens) {
    const before = value.slice(0, match.index + (match[0].startsWith('#') ? 1 : 0));
    const after = value.slice(match.index + match[0].length);
    const prefixed = /^(?:po|inv|ord)\d/i.test(match[1]);
    if (bareReply || prefixed || REFERENCE_LABEL.test(before) || REFERENCE_SUFFIX.test(after)) add(match[1]);
  }
  return candidates.slice(0, 3);
}

/** Whether a reference looks like a carrier tracking number rather than an order number. */
export function isTrackingShape(value) {
  return TRACKING_SHAPE.test(orderKey(value));
}

/** Whether the whole message is just a carrier tracking number (optionally with filler like "tracking number:"). */
export function isTrackingNumberMessage(text) {
  const sole = soleToken(String(text || '').slice(0, 600));
  return Boolean(sole) && TRACKING_SHAPE.test(sole);
}

const ASKS_FOR_ORDER_NUMBER = /\b(?:order|po|purchase order|tracking)\s*(?:#|number|no\.?)(?:[^.!?\n]{0,120})\?/i;

/** Whether a generated reply asked the customer for an order, PO or tracking number. */
export function asksForOrderNumber(reply) {
  return ASKS_FOR_ORDER_NUMBER.test(String(reply || ''));
}

/**
 * Parse RFC 4180 CSV text (quoted fields, escaped quotes, CRLF) into rows.
 * @param {string} text - CSV document.
 * @returns {string[][]} Rows of raw field values.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text || '').replace(/^﻿/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(cells => cells.some(cell => cell.trim()));
}

const COLUMN_ALIASES = {
  reference: ['po', 'po number', 'po #', 'purchase order', 'order', 'order number', 'order #'],
  tracking: ['tracking', 'tracking number', 'tracking #', 'tracking no'],
  carrier: ['carrier', 'carrier code', 'scac', 'ship method', 'shipping carrier']
};

const CARRIERS = [
  { pattern: /^UPS/, name: 'UPS', url: number => `https://www.ups.com/track?tracknum=${number}` },
  { pattern: /^(?:FD|FX|FEDEX)/, name: 'FedEx', url: number => `https://www.fedex.com/fedextrack/?trknbr=${number}` },
  { pattern: /^USPS|^USP$/, name: 'USPS', url: number => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${number}` },
  { pattern: /^(?:ONTR|ONTRAC)/, name: 'OnTrac', url: number => `https://www.ontrac.com/tracking/?number=${number}` }
];
const TRACKING_NUMBER = /^[A-Z0-9]{8,40}$/;

/**
 * Describe a carrier code from the feed and build its official tracking URL.
 * @param {string} code - Carrier or SCAC code such as UPSN, FDEG, USPS or ONTR.
 * @param {string} tracking - Tracking number.
 * @returns {{name: string, url: string|null}} Display name and tracking URL when the carrier is known.
 */
export function carrierTracking(code, tracking) {
  const normalized = String(code || '').toUpperCase().replace(/[^A-Z]/g, '');
  const number = String(tracking || '').toUpperCase().replace(/\s/g, '');
  const carrier = CARRIERS.find(item => item.pattern.test(normalized));
  const valid = TRACKING_NUMBER.test(number);
  return {
    name: carrier?.name || (normalized ? normalized.slice(0, 12) : 'Carrier'),
    url: carrier && valid ? carrier.url(encodeURIComponent(number)) : null
  };
}

/** Exact carrier tracking pages the backend may attach as link buttons. */
export function isCarrierTrackingUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    const allowed = {
      'www.ups.com': ['/track', 'tracknum'],
      'www.fedex.com': ['/fedextrack/', 'trknbr'],
      'tools.usps.com': ['/go/TrackConfirmAction', 'tLabels'],
      'www.ontrac.com': ['/tracking/', 'number']
    }[url.hostname];
    return Boolean(allowed) && url.pathname === allowed[0] && TRACKING_NUMBER.test(url.searchParams.get(allowed[1]) || '');
  } catch {
    return false;
  }
}

/**
 * Index the shipment feed by order number.
 * @param {string} text - CSV with order/PO, tracking and carrier columns.
 * @returns {{orders: Map<string, Object>, tracking: Map<string, Object>, rows: number}} Order key or tracking number -> { reference, shipments }.
 */
export function parseOrderFeed(text) {
  const [header = [], ...body] = parseCsv(text);
  const names = header.map(name => name.trim().toLowerCase());
  const column = key => names.findIndex(name => COLUMN_ALIASES[key].includes(name));
  const columns = { reference: column('reference'), tracking: column('tracking'), carrier: column('carrier') };
  if (columns.reference < 0 || columns.tracking < 0) {
    throw new Error('Order feed must contain PO and Tracking columns');
  }
  const orders = new Map();
  let rows = 0;
  for (const cells of body) {
    const reference = (cells[columns.reference] || '').trim();
    const tracking = (cells[columns.tracking] || '').toUpperCase().replace(/\s/g, '');
    const key = orderKey(reference);
    if (!key || !TRACKING_NUMBER.test(tracking)) continue;
    rows += 1;
    const entry = orders.get(key) || { reference, shipments: [] };
    if (!entry.shipments.some(item => item.tracking === tracking)) {
      entry.shipments.push({ tracking, carrier: columns.carrier < 0 ? '' : (cells[columns.carrier] || '').trim() });
    }
    orders.set(key, entry);
  }
  // Customers often drop the hyphens ("123456789A"); index that spelling too unless it is ambiguous.
  const compact = new Map();
  for (const [key, entry] of orders) {
    const alias = key.replace(/-/g, '');
    if (alias !== key && !orders.has(alias)) compact.set(alias, compact.has(alias) ? null : entry);
  }
  for (const [alias, entry] of compact) if (entry) orders.set(alias, entry);
  // Customers often paste the tracking number from their shipping email instead of the order number.
  const tracking = new Map();
  for (const entry of new Set(orders.values())) {
    for (const shipment of entry.shipments) if (!tracking.has(shipment.tracking)) tracking.set(shipment.tracking, entry);
  }
  return { orders, tracking, rows };
}

/**
 * Bound the saved order-lookup progress for one conversation.
 * @param {*} value - Saved order state.
 * @returns {{awaiting: boolean, recent: number, asks: number, lookups: number, notFound: number}} Normalized state.
 */
export function normalizeOrder(value) {
  const state = value && typeof value === 'object' ? value : {};
  const count = (number, max) => Number.isInteger(number) && number > 0 ? Math.min(number, max) : 0;
  return {
    awaiting: state.awaiting === true,
    recent: count(state.recent, ORDER_CONTEXT_TURNS),
    asks: count(state.asks, 10),
    lookups: count(state.lookups, 50),
    notFound: count(state.notFound, 10)
  };
}
