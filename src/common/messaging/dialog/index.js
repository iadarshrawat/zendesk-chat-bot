import { createHash } from 'node:crypto';

// Short-term dialog memory. It records what the bot already asked and whether
// recent replies failed, so a later turn can move forward instead of repeating
// the same fallback or the same question.
const MAX_REPLY_KEYS = 4;
const MAX_ASKED_QUESTIONS = 6;
const MAX_STREAK = 9;
const PHONE_NUMBER = /(?<![\d+])(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/;
const PHONE_CONTEXT = /\b(?:call|phone|cell|mobile|number|reach me|text me|contact me|callback|call back)\b/i;

function cleanText(value, limit) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}

function boundedCount(value) {
  return Number.isInteger(value) && value > 0 ? Math.min(value, MAX_STREAK) : 0;
}

/**
 * Normalize saved dialog memory; invalid values become an empty memory.
 * @param {*} value - Saved dialog memory.
 * @returns {Object} Bounded dialog memory.
 */
export function normalizeDialog(value) {
  const dialog = value && typeof value === 'object' ? value : {};
  const strings = (list, limit, max) => (Array.isArray(list) ? list : [])
    .map(item => cleanText(item, limit)).filter(Boolean).slice(-max);
  return {
    fallbackStreak: boundedCount(dialog.fallbackStreak),
    clarifyStreak: boundedCount(dialog.clarifyStreak),
    recentReplyKeys: strings(dialog.recentReplyKeys, 16, MAX_REPLY_KEYS),
    askedQuestions: strings(dialog.askedQuestions, 240, MAX_ASKED_QUESTIONS),
    callbackPhone: cleanText(dialog.callbackPhone, 32)
  };
}

/** Compare replies by meaning-bearing text, ignoring formatting and whitespace. */
export function replyKey(text) {
  const normalized = String(text || '').normalize('NFKC').toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return normalized ? createHash('sha256').update(normalized).digest('hex').slice(0, 16) : '';
}

/** A reply that could not answer the customer's request from verified evidence. */
export function isFallbackResult(result) {
  return result?.status === 'insufficient' && result.informationNeeded !== 'customer';
}

/**
 * Extract a callback number the customer typed, only when they framed it as contact detail.
 * @param {string} text - Customer message.
 * @returns {string} Formatted number, or an empty string.
 */
export function findCallbackPhone(text) {
  const value = String(text || '');
  const match = PHONE_NUMBER.exec(value);
  if (!match) return '';
  // A bare 10-digit run could be a serial or order number; require contact wording
  // unless the number is already written in a phone layout such as 929-365-0130.
  const phoneLayout = /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(match[0]);
  if (!phoneLayout && !PHONE_CONTEXT.test(value)) return '';
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * Record the delivered reply in dialog memory.
 * @param {Object} previous - Saved dialog memory.
 * @param {Object} answer - Reply status, text and pending question.
 * @param {Object} options - question: current customer message; topicChanged resets the streaks.
 * @returns {Object} Next dialog memory.
 */
export function updateDialog(previous, answer = {}, { question = '', topicChanged = false } = {}) {
  const dialog = normalizeDialog(previous);
  const phone = findCallbackPhone(question);
  if (phone) dialog.callbackPhone = phone;
  if (!answer.reply) return dialog;
  const fallback = isFallbackResult(answer);
  const clarify = answer.status === 'clarify';
  dialog.fallbackStreak = fallback ? (topicChanged ? 0 : dialog.fallbackStreak) + 1 : 0;
  dialog.clarifyStreak = clarify ? (topicChanged ? 0 : dialog.clarifyStreak) + 1 : 0;
  const key = replyKey(answer.reply);
  if (key) dialog.recentReplyKeys = [...dialog.recentReplyKeys.filter(existing => existing !== key), key].slice(-MAX_REPLY_KEYS);
  const asked = cleanText(answer.pendingQuestion || (clarify ? answer.reply : ''), 240);
  if (asked && !dialog.askedQuestions.includes(asked)) {
    dialog.askedQuestions = [...dialog.askedQuestions, asked].slice(-MAX_ASKED_QUESTIONS);
  }
  return normalizeDialog(dialog);
}

function warrantyLines(warranty = {}) {
  const labels = { model: 'Model', issue: 'Issue', purchaseDate: 'Purchase date', retailer: 'Retailer' };
  return Object.entries(labels)
    .map(([field, label]) => {
      const value = cleanText(warranty.details?.[field]?.value, 120);
      return value ? `- ${label}: ${value}` : '';
    })
    .filter(Boolean);
}

/**
 * Summarize what the customer already told us, so a human can continue without re-asking.
 * @param {Object} state - Normalized conversation state.
 * @returns {Array<string>} Markdown bullet lines.
 */
export function caseSummaryLines(state = {}) {
  const product = cleanText(state.productReference, 120);
  const request = cleanText(state.activeRequest, 220);
  const warranty = warrantyLines(state.warranty);
  const lines = [
    product && !warranty.some(line => line.startsWith('- Model:')) ? `- Product: ${product}` : '',
    request ? `- Request: ${request}` : '',
    ...warranty,
    state.warranty?.uploads?.some(upload => upload.readable) ? '- Photos/receipt: received in this chat' : '',
    state.dialog?.callbackPhone ? `- Callback number: ${state.dialog.callbackPhone}` : ''
  ];
  return lines.filter(Boolean);
}

/**
 * Replace a repeated fallback or question with a reply that moves the case forward.
 * @param {Object} result - Generated reply result; updated in place.
 * @param {Object} state - Conversation state before this turn's update.
 * @returns {string|null} Guard reason when the reply changed.
 */
export function applyDialogGuard(result, state = {}) {
  if (!result?.reply) return null;
  const dialog = normalizeDialog(state.dialog);
  const key = replyKey(result.reply);
  const repeated = Boolean(key) && dialog.recentReplyKeys.includes(key);

  if (isFallbackResult(result) && (dialog.fallbackStreak >= 1 || repeated)) {
    const summary = caseSummaryLines(state);
    const opening = dialog.fallbackStreak >= 2
      ? "I still don't have a verified answer for this, so I'd rather not keep you going in circles."
      : "I'm sorry, I still couldn't find a verified answer for this, and I don't want to send you the same reply again.";
    result.reply = [
      opening,
      summary.length ? `Here's what you've shared so far, so nobody needs to ask again:\n\n${summary.join('\n')}` : '',
      'Our support team can pick this up from here.'
    ].filter(Boolean).join('\n\n');
    result.pendingQuestion = null;
    result.offerAgent = true;
    result.dialogGuard = 'repeated_fallback';
    return result.dialogGuard;
  }

  // Warranty intake caps its own questions; only an exact repeat needs this guard there.
  const longClarifyRun = dialog.clarifyStreak >= 3 && result.backendWorkflow !== 'warranty_intake';
  if (result.status === 'clarify' && (repeated || longClarifyRun)) {
    // The customer may not have this detail. Keep the question, but give a
    // clear way forward instead of asking the same thing indefinitely.
    result.reply = `${result.reply.trim()}\n\nIf you don't have this detail handy, that's okay. Just reply “agent” and our support team will take it from here.`;
    result.dialogGuard = 'repeated_question';
    return result.dialogGuard;
  }
  return null;
}
