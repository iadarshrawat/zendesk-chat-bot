import { customerMessages } from '../../../lib/message/index.js';

// A short "working on it" message for slow turns. Zendesk messaging hides the
// composer while the most recent message carries blockChatInput, so the reply
// that follows (sent without it) brings the composer back.

/** Sunshine message metadata key marking our status messages so history and transcripts can skip them. */
export const THINKING_METADATA_KEY = 'bot_status';

// blockChatInput is not supported on third-party channels; never send a status there.
const THIRD_PARTY_CHANNELS = new Set([
  'whatsapp', 'messenger', 'instagram', 'line', 'telegram', 'viber', 'twilio', 'messagebird', 'wechat',
  'kakao', 'apple', 'googlerbm', 'mailgun', 'slack', 'sms', 'email'
]);
const DOCUMENT_REQUEST = /\b(?:manuals?|pdfs?|sds|safety data sheets?|user guides?|instructions?|spec(?:ification)?s?|documents?|docs)\b/i;
const STATUS_TEXTS = new Set([
  customerMessages.thinkingDefault,
  customerMessages.thinkingDocument,
  customerMessages.thinkingFile,
  customerMessages.thinkingRelease
]);

/** Whether slow turns show a status message and hide the composer (BOT_THINKING_STATUS). */
export function thinkingStatusEnabled() {
  return /^(?:1|true|yes|on)$/i.test(String(process.env.BOT_THINKING_STATUS || '').trim());
}

/**
 * Whether the status also hides the composer (BOT_THINKING_STATUS_HIDE_COMPOSER, default off).
 * Zendesk messaging can only hide the whole input box (blockChatInput); it has no public way to
 * disable just the send button, so by default the status is shown and the customer can keep typing.
 */
export function thinkingStatusHidesComposer() {
  return /^(?:1|true|yes|on)$/i.test(String(process.env.BOT_THINKING_STATUS_HIDE_COMPOSER || '').trim());
}

/** How long after the customer's message the status appears if no reply is ready (BOT_THINKING_STATUS_DELAY_MS). */
export function thinkingStatusDelayMs() {
  const value = Number(process.env.BOT_THINKING_STATUS_DELAY_MS ?? 3000);
  return Number.isFinite(value) ? Math.min(Math.max(value, 500), 15_000) : 3000;
}

/** Only customer messages from the Web Widget or Zendesk SDKs, never form submissions or third-party channels. */
export function thinkingStatusEligible(message) {
  if (!message || message.content?.type === 'formResponse') return false;
  return !THIRD_PARTY_CHANNELS.has(String(message.source?.type || '').toLowerCase());
}

/**
 * Pick the status wording for what the bot is doing; it never promises an outcome.
 * @param {Object} input - hasAttachment and the customer text.
 * @returns {string} Customer-visible status text.
 */
export function thinkingStatusText({ hasAttachment = false, text = '' } = {}) {
  if (hasAttachment) return customerMessages.thinkingFile;
  if (DOCUMENT_REQUEST.test(String(text))) return customerMessages.thinkingDocument;
  return customerMessages.thinkingDefault;
}

/** Whether a transcript line is one of our status messages rather than an answer. */
export function isThinkingStatusText(text) {
  return STATUS_TEXTS.has(String(text || '').trim());
}

/** Whether a Sunshine message is one of our status messages (by metadata, or by exact business text). */
export function isThinkingStatusMessage(message) {
  if (!message || message.author?.type !== 'business') return false;
  if (message.metadata?.[THINKING_METADATA_KEY]) return true;
  return isThinkingStatusText(message.content?.text || message.content?.markdownText);
}
