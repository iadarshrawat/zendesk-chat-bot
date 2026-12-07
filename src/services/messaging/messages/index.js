import { createSunshineClient } from '../../../api/sunshine/client/index.js';
import {
  postConversationMessage,
  postConversationActivity,
  fetchConversationMessages,
  markDeliveryUncertain
} from '../../../api/sunshine/conversations/index.js';
import { requestOptions } from '../../../api/request/index.js';
import { RAG_CONFIG } from '../../../config/rag/index.js';
import { checkResponseBudget, getResponseBudget, runWithDeadline } from '../../../common/utils/responseBudget/index.js';
import { safeErrorMetadata, startStage } from '../../../common/utils/timingLogger/index.js';
import { getSupportBrandByWidgetId, resolveSupportBrand } from '../../../config/brands/index.js';
import { customerMessages } from '../../../lib/message/index.js';
import { customerLinkMessage } from '../../../common/messaging/officialLinks/index.js';
import { isCarrierTrackingUrl } from '../../../common/messaging/orders/index.js';
import { isThinkingStatusMessage } from '../../../common/messaging/thinking/index.js';
import { hasMessageAttachment } from '../../../common/messaging/attachments/index.js';
import { getInboxDelivery } from '../../../common/messaging/delivery/index.js';
import { saveDeliveredLinks } from '../../../models/linkDeliveries/index.js';

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const IGNORED_HISTORY_MESSAGE = 'What would you like to know next?';

function messageSupportBrand(brand, brandId) {
  if (brandId == null) return resolveSupportBrand(brand);
  try {
    return getSupportBrandByWidgetId(brandId);
  } catch (error) {
    if (error.code !== 'SUPPORT_BRAND_NOT_CONFIGURED') throw error;
    return null;
  }
}

function businessAuthor(brand) {
  return { type: 'business', ...(brand?.avatarUrl && { avatarUrl: brand.avatarUrl }) };
}

/**
 * Build the existing business-authored text payload and optional quick-reply actions.
 * @param {string|Object} message - Text or the existing structured customer message.
 * @param {Object} options - Optional support brand or authoritative conversation brandId.
 * @returns {Object} The Sunshine message payload with unchanged quick-reply identifiers.
 */
export function buildTextMessage(message, options = {}) {
  const brand = messageSupportBrand(options.brand ?? message?.brand, options.brandId);
  const formatted = customerLinkMessage(typeof message === 'string' ? message : message.text, brand?.key ?? message?.brand, { buttonOnly: true });
  const text = formatted.text;
  const quickReplies = typeof message === 'object' ? message.quickReplies : null;
  const hasQuickReplies = quickReplies && quickReplies.length > 0;
  // Carrier tracking buttons are built by the backend from the shipment feed,
  // never taken from generated text, and only for exact carrier tracking pages.
  const trackingLinks = (typeof message === 'object' && Array.isArray(message?.trackingLinks) ? message.trackingLinks : [])
    .filter(link => isCarrierTrackingUrl(link?.uri))
    .map(link => ({ text: String(link.text || '').replace(/[*_`<>]/g, '').trim().slice(0, 40) || 'Track package', uri: link.uri }));
  const actions = hasQuickReplies
    ? quickReplies.map(quickReply => ({
        type: 'reply',
        text: quickReply,
        payload: quickReply.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
      }))
    : [...trackingLinks, ...formatted.links].slice(0, 3).map(link => ({ type: 'link', ...link }));

  return {
    author: businessAuthor(brand),
    content: {
      type: 'text',
      markdownText: text,
      ...(actions?.length > 0 && { actions })
    }
  };
}

/**
 * Send text or quick replies within the caller's deadline and mark uncertain delivery for quarantine.
 * @param {string} conversationId - Sunshine conversation ID.
 * @param {string|Object} message - Text or the existing structured customer message.
 * @param {Object} options - Optional support brand/brandId, timeoutMs and cancellation signal for delivery.
 * @returns {Promise<Object>} The Sunshine response data; propagates the original delivery error.
 */
export async function sendSunshineMessage(conversationId, message, options = {}) {
  const delivery = getInboxDelivery();
  const requestDeadline = {
    stage: 'sunshine.message_send',
    timeoutCode: 'SUNSHINE_SEND_TIMEOUT',
    ...options,
    timeoutMs: options.timeoutMs ?? RAG_CONFIG.conversation.sendTimeoutMs ?? 10_000
  };
  let postStarted = false;
  const span = startStage('sunshine.message_send', {
    conversationId,
    replyChars: typeof message === 'string' ? message.length : message?.text?.length || 0,
    timeoutMs: requestDeadline.timeoutMs
  });

  try {
    if (!process.env.SUNSHINE_APP_ID) {
      throw new Error('SUNSHINE_APP_ID not configured in .env');
    }

    const sunshineClient = createSunshineClient();
    const payload = buildTextMessage(message, options);
    const response = await runWithDeadline(
      async ({ signal, timeoutMs }) => {
        await delivery?.beforeSend(signal);
        signal?.throwIfAborted();
        postStarted = true;
        const sent = await postConversationMessage(sunshineClient, conversationId, payload, requestOptions(signal, timeoutMs));
        if (delivery) delivery.sent = true;
        return sent;
      },
      requestDeadline
    );

    span.end({ httpStatus: response.status });
    if (delivery) {
      const links = (payload.content.actions || []).filter(action => action.type === 'link');
      const messageId = response.data?.messages?.[0]?.id || response.data?.message?.id;
      await saveDeliveredLinks(messageId, links).catch(error =>
        console.warn('Delivered link evidence unavailable', safeErrorMetadata(error)));
    }

    return response.data;
  } catch (error) {
    span.fail(error);
    // A POST without a definitive response may already have been delivered.
    // The inbox must quarantine it instead of automatically posting twice.
    if (postStarted) markDeliveryUncertain(error);
    else error.deliveryUncertain = false;
    console.error('Failed to send Sunshine message', {
      ...safeErrorMetadata(error),
      timeoutMs: requestDeadline.timeoutMs,
      postStarted,
      deliveryUncertain: error.deliveryUncertain === true
    });
    throw error;
  }
}

/**
 * Resolve the conversation's support brand and send its existing welcome text.
 * @param {Object} event - Sunshine webhook event.
 * @returns {Promise<Object>} The delivered welcome message response.
 */
export async function sendWelcomeMessage(event) {
  const conversationId = event.payload?.conversation?.id;
  const brand = getSupportBrandByWidgetId(event.payload?.conversation?.brandId);

  return sendSunshineMessage(conversationId, customerMessages.welcome(brand.displayName), { brand: brand.key });
}

/**
 * Send a form with the existing timeout and uncertain-delivery marking.
 * @param {string} conversationId - Sunshine conversation ID.
 * @param {Array<Object>} fields - Existing Sunshine form fields.
 * @param {Object} options - Optional support brand/brandId, timeoutMs and mode-specific prompt for form delivery.
 * @returns {Promise<Object>} The Sunshine response data; rejects on a form-delivery failure.
 */
export async function sendSunshineForm(conversationId, fields, options = {}) {
  const client = createSunshineClient();
  const delivery = getInboxDelivery();
  let postStarted = false;

  try {
    await delivery?.beforeSend(options.signal);
    options.signal?.throwIfAborted();
    postStarted = true;
    const response = await postConversationMessage(
      client,
      conversationId,
      {
        author: businessAuthor(messageSupportBrand(options.brand, options.brandId)),
        content: {
          type: 'form',
          text: options.prompt || customerMessages.formPrompt,
          fields
        }
      },
      [{ timeout: options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS }]
    );

    if (delivery) delivery.sent = true;
    return response.data;
  } catch (error) {
    if (postStarted) markDeliveryUncertain(error);
    throw error;
  }
}

/**
 * Send the start or stop activity while treating typing failures as non-fatal.
 * @param {string} conversationId - Sunshine conversation ID.
 * @param {string|boolean} state - start or stop; true and false retain compatibility.
 * @param {string|null} _userId - Unused compatibility argument; activities remain business-authored.
 * @param {Object} options - Optional timeoutMs and cancellation signal for the activity.
 * @returns {Promise<Object|null>} Activity response data, or null when the activity could not be sent.
 */
export async function sendTypingIndicator(conversationId, state = 'start', _userId = null, options = {}) {
  const isStarting = state === true || state === 'start';
  const span = startStage(isStarting ? 'sunshine.typing_start' : 'sunshine.typing_stop', {
    conversationId,
    timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  });

  try {
    if (!process.env.SUNSHINE_APP_ID) {
      throw new Error('SUNSHINE_APP_ID not configured in .env');
    }

    const sunshineClient = createSunshineClient();
    const activityType = isStarting ? 'typing:start' : 'typing:stop';
    const payload = {
      author: { type: 'business' },
      type: activityType
    };

    const response = await runWithDeadline(
      ({ signal, timeoutMs }) =>
        postConversationActivity(sunshineClient, conversationId, payload, {
          signal,
          timeoutMs
        }),
      { ...options, stage: isStarting ? 'sunshine.typing_start' : 'sunshine.typing_stop', timeoutCode: 'SUNSHINE_TYPING_TIMEOUT' }
    );

    span.end({ httpStatus: response.status });

    return response.data;
  } catch (error) {
    span.fail(error);
    console.warn('Typing indicator unavailable', safeErrorMetadata(error));

    return null;
  }
}

/**
 * Read only earlier conversation text and retain the configured history-message and character limits.
 * @param {string} conversationId - Sunshine conversation ID.
 * @param {Object} options - Options: beforeMessageId.
 * @returns {Promise<string>} Safe recent conversation text, or the existing empty fallback on fetch failure.
 */
export async function getConversationHistory(conversationId, { beforeMessageId = null } = {}) {
  const budget = getResponseBudget();
  const timeoutMs = budget
    ? Math.min(budget.remaining(), RAG_CONFIG.conversation?.historyTimeoutMs ?? 1500)
    : DEFAULT_REQUEST_TIMEOUT_MS;
  const span = startStage('sunshine.history', {
    conversationId,
    timeoutMs
  });

  try {
    const client = createSunshineClient();
    budget?.check();
    const response = await runWithDeadline(
      ({ signal, timeoutMs: boundedTimeoutMs }) =>
        fetchConversationMessages(client, conversationId, {
          signal,
          timeoutMs: boundedTimeoutMs
        }),
      { timeoutMs, signal: budget?.signal, stage: 'sunshine.history', timeoutCode: 'SUNSHINE_HISTORY_TIMEOUT' }
    );

    let messages = Array.isArray(response.data.messages) ? response.data.messages : [];
    const currentIndex = beforeMessageId ? messages.findIndex(message => message.id === beforeMessageId) : -1;

    if (beforeMessageId && currentIndex < 0) {
      // Old queued messages may be outside the API's most recent page. Saved
      // case state is safer than mixing later messages into this earlier turn.
      console.warn('Current message absent from history page; using saved case state', beforeMessageId);
      span.end({ outcome: 'current_message_not_in_page', historyChars: 0 });

      return '';
    }

    if (currentIndex >= 0) {
      messages = messages.slice(0, currentIndex);
    }

    const history = messages
      .filter(message => {
        const text = message.content?.text || message.content?.markdownText;
        if ((typeof text !== 'string' || !text.trim()) && !hasMessageAttachment(message)) {
          return false;
        }

        // Status lines ("Looking into that…") are not answers and must not shape the next reply.
        return !(message.author?.type === 'business' && text === IGNORED_HISTORY_MESSAGE) && !isThinkingStatusMessage(message);
      })
      .slice(-RAG_CONFIG.conversation.historyMessages)
      .map(message => {
        const role = message.author?.type === 'business' ? 'Bot' : 'User';

        return `${role}: ${message.content.text || message.content.markdownText || '[customer uploaded a file; do not assume its contents]'}`;
      })
      .join('\n')
      .slice(-16_000);

    span.end({ httpStatus: response.status, historyChars: history.length });

    return history;
  } catch (error) {
    span.fail(error);
    checkResponseBudget();
    console.warn('Conversation history unavailable; continuing with saved case state', safeErrorMetadata(error));

    return '';
  }
}
