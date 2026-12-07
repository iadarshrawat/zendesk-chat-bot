// Namespace imports: test doubles of these modules may omit the functions, which
// simply leaves the status feature inactive instead of failing to load.
import * as sunshineClient from '../../../api/sunshine/client/index.js';
import * as sunshine from '../../../api/sunshine/conversations/index.js';
import { requestOptions } from '../../../api/request/index.js';
import { getSupportBrandByWidgetId } from '../../../config/brands/index.js';
import { customerMessages } from '../../../lib/message/index.js';
import { logStage, safeErrorMetadata } from '../../../common/utils/timingLogger/index.js';
import {
  THINKING_METADATA_KEY,
  isThinkingStatusMessage,
  thinkingStatusDelayMs,
  thinkingStatusEligible,
  thinkingStatusEnabled,
  thinkingStatusHidesComposer
} from '../../../common/messaging/thinking/index.js';

const STATUS_SEND_TIMEOUT_MS = 3_000;
const CHECK_TIMEOUT_MS = 3_000;
const RELEASE_SEND_TIMEOUT_MS = 5_000;
const TYPING_TIMEOUT_MS = 1_500;

function businessAuthor(brandId) {
  try {
    const avatarUrl = brandId == null ? null : getSupportBrandByWidgetId(brandId)?.avatarUrl;
    return { type: 'business', ...(avatarUrl && { avatarUrl }) };
  } catch {
    return { type: 'business' };
  }
}

/**
 * Sunshine transport for status messages. These sends deliberately bypass the inbox
 * delivery fence: a status is not the reply, so a failure after it must still let the
 * job retry and deliver the real answer instead of being quarantined as "already sent".
 */
const sunshineTransport = {
  available() {
    return typeof sunshine.postConversationMessage === 'function' && typeof sunshineClient.createSunshineClient === 'function';
  },
  async post(conversationId, payload, timeoutMs) {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await sunshine.postConversationMessage(sunshineClient.createSunshineClient(), conversationId, payload,
      requestOptions(signal, timeoutMs));
    return response?.data;
  },
  async latest(conversationId, timeoutMs) {
    if (typeof sunshine.fetchConversationMessages !== 'function') throw new Error('Conversation messages are unavailable');
    const response = await sunshine.fetchConversationMessages(sunshineClient.createSunshineClient(), conversationId,
      { signal: AbortSignal.timeout(timeoutMs), timeoutMs });
    const messages = Array.isArray(response?.data?.messages) ? response.data.messages : [];
    return messages.at(-1) || null;
  },
  async typing(conversationId) {
    if (typeof sunshine.postConversationActivity !== 'function') return;
    await sunshine.postConversationActivity(sunshineClient.createSunshineClient(), conversationId,
      { author: { type: 'business' }, type: 'typing:start' }, { signal: AbortSignal.timeout(TYPING_TIMEOUT_MS), timeoutMs: TYPING_TIMEOUT_MS });
  }
};

function statusMessage(text, brandId, { kind, blockChatInput = false }) {
  return {
    author: businessAuthor(brandId),
    content: { type: 'text', text, ...(blockChatInput && { blockChatInput: true }) },
    metadata: { [THINKING_METADATA_KEY]: kind }
  };
}

// A request that got no HTTP answer may still have been accepted by Sunshine.
function uncertain(error) {
  return !error?.response || error.response.status === 408 || error.response.status >= 500;
}

/**
 * Show a status message (and hide the composer) when a reply is not ready soon after the customer wrote.
 * Call settle() before sending the reply, afterReply() once it is delivered, and release() if it failed.
 * @param {Object} options - conversationId, brandId, the customer message, sentAt (ms), describe() for the
 *   status text, and optional enabled/hideComposer/delayMs/transport overrides for tests.
 * @returns {{settle: Function, afterReply: Function, release: Function, cancel: Function, state: Function}} Controller.
 */
export function createThinkingStatus({
  conversationId,
  brandId,
  message,
  sentAt = Date.now(),
  describe = () => customerMessages.thinkingDefault,
  enabled = thinkingStatusEnabled(),
  hideComposer = thinkingStatusHidesComposer(),
  delayMs = thinkingStatusDelayMs(),
  transport = sunshineTransport
}) {
  // idle → scheduled → sending → shown | uncertain | failed; scheduled → cancelled
  let state = 'idle';
  let timer = null;
  let inFlight = null;
  let statusId = null;

  function fire() {
    timer = null;
    if (state !== 'scheduled') return;
    state = 'sending';
    let text;
    try {
      text = describe();
    } catch {
      text = customerMessages.thinkingDefault;
    }
    inFlight = transport.post(conversationId, statusMessage(text, brandId, { kind: 'thinking', blockChatInput: hideComposer }),
      STATUS_SEND_TIMEOUT_MS)
      .then(data => {
        statusId = data?.messages?.[0]?.id || data?.message?.id || null;
        state = 'shown';
        logStage('thinking.status_sent', { outcome: 'shown' });
        // A new business message ends the widget's typing dots; keep showing that work continues.
        transport.typing(conversationId).catch(() => {});
      })
      .catch(error => {
        state = uncertain(error) ? 'uncertain' : 'failed';
        logStage('thinking.status_failed', { outcome: state, ...safeErrorMetadata(error) });
      });
  }

  if (enabled && conversationId && thinkingStatusEligible(message) && transport.available?.() !== false) {
    state = 'scheduled';
    timer = setTimeout(fire, Math.max(0, delayMs - (Date.now() - sentAt)));
    timer.unref?.();
  }

  /** Whether the latest message is a status that hides the composer (not our reply, a customer message or a release). */
  function isComposerBlockingStatus(latest) {
    if (!latest) return false;
    if (statusId && latest.id === statusId) return true;
    const text = latest.content?.text || latest.content?.markdownText || '';
    return isThinkingStatusMessage(latest) && latest.metadata?.[THINKING_METADATA_KEY] !== 'release' &&
      text !== customerMessages.thinkingRelease;
  }

  /** The composer may still be hidden by our status; post a plain message if the status is the latest one. */
  async function ensureComposerVisible({ sendWhenUnknown }) {
    let latest;
    try {
      latest = await transport.latest(conversationId, CHECK_TIMEOUT_MS);
    } catch (error) {
      logStage('thinking.check_failed', safeErrorMetadata(error));
      if (!sendWhenUnknown) return false;
      latest = undefined;
    }
    if (latest !== undefined && !isComposerBlockingStatus(latest)) return false;
    try {
      await transport.post(conversationId, statusMessage(customerMessages.thinkingRelease, brandId, { kind: 'release' }),
        RELEASE_SEND_TIMEOUT_MS);
      logStage('thinking.composer_released', { outcome: 'released' });
      return true;
    } catch (error) {
      logStage('thinking.release_failed', safeErrorMetadata(error));
      return false;
    }
  }

  return {
    state: () => state,

    /** Stop a pending status and wait for one already on its way, so the reply is always posted after it. */
    async settle() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (state === 'scheduled') state = 'cancelled';
      if (inFlight) await inFlight;
    },

    /** After the reply was delivered: a status whose send timed out may have landed after it. */
    async afterReply() {
      if (!hideComposer || state !== 'uncertain') return false;
      return ensureComposerVisible({ sendWhenUnknown: false });
    },

    /** The reply was not delivered: do not leave the customer without a composer while the job retries. */
    async release() {
      await this.settle();
      // A status that did not hide the composer needs no release; the job's retry sends the reply.
      if (!hideComposer || (state !== 'shown' && state !== 'uncertain')) return false;
      return ensureComposerVisible({ sendWhenUnknown: state === 'shown' });
    },

    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (state === 'scheduled') state = 'cancelled';
    }
  };
}
