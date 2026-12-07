import {
  acceptsAgentOffer,
  acceptsPendingAgentOffer,
  cancelsAgentRequest,
  confirmsAgentRequest,
  needsFormHelp,
  asksHandoffStatus,
  requestsHumanDirectly
} from '../handoff/index.js';
import { isSupportHoursQuestion, mightRequestHumanSupport } from '../intent/index.js';
import { hasMessageAttachment } from '../attachments/index.js';

// Customers often split one request across quick messages ("hi" / "my heater" /
// "CZ230ER won't turn on"). A plain text message followed by a newer queued
// message is answered together with it instead of getting its own reply.
const MAX_COMBINED_MESSAGES = 3;
const MAX_COMBINED_CHARS = 1_500;
const FILE_PLACEHOLDER = /^\[customer uploaded a file/i;

/** Wait for this long after a message arrives before deciding whether more are coming. */
export function burstSettleMs() {
  const value = Number(process.env.BOT_BURST_SETTLE_MS ?? 1200);
  return Number.isFinite(value) && value >= 0 ? Math.min(value, 5000) : 1200;
}

/**
 * Only free-text product messages may be folded into a later message. Handoff
 * controls, form responses, quick replies and uploads always run on their own.
 * @param {Object} message - Sunshine customer message.
 * @returns {boolean} Whether a newer message may answer this one too.
 */
export function isSupersedableMessage(message) {
  const content = message?.content;
  const text = content?.text || content?.markdownText || '';
  if (content?.type !== 'text' || content.payload || !text.trim() || hasMessageAttachment(message)) return false;
  return ![
    acceptsAgentOffer, acceptsPendingAgentOffer, cancelsAgentRequest, confirmsAgentRequest, needsFormHelp,
    asksHandoffStatus, requestsHumanDirectly, mightRequestHumanSupport, isSupportHoursQuestion
  ].some(check => check(text));
}

function historyTurns(history) {
  return [...String(history || '').matchAll(/(?:^|\n)(User|Bot):\s*([\s\S]*?)(?=\n(?:User|Bot):|$)/g)]
    .map(match => ({ role: match[1], text: match[2].trim(), length: match[0].length }));
}

/**
 * Fold customer messages that never received a reply (the start of a burst)
 * into the current question, and drop them from history so they are not read twice.
 * @param {string} history - Formatted "User:"/"Bot:" history before the current message.
 * @param {string} question - Current customer message.
 * @returns {{history: string, question: string, combined: number}} Updated turn input.
 */
export function combineUnansweredMessages(history, question) {
  const turns = historyTurns(history);
  const trailing = [];
  for (let index = turns.length - 1; index >= 0 && turns[index].role === 'User'; index -= 1) trailing.unshift(turns[index]);
  // Customer turns after the last business message were never answered: either
  // a burst the worker folded into this turn, or an earlier failed turn.
  const pending = trailing.slice(-MAX_COMBINED_MESSAGES)
    .map(turn => turn.text)
    .filter(text => text && !FILE_PLACEHOLDER.test(text) && text !== String(question || '').trim());
  if (!pending.length) return { history, question, combined: 0 };
  const combinedQuestion = [...pending, question].filter(Boolean).join('\n').slice(-MAX_COMBINED_CHARS);
  const keptChars = turns.slice(0, turns.length - trailing.length).reduce((total, turn) => total + turn.length, 0);
  return { history: String(history).slice(0, keptChars).trim(), question: combinedQuestion, combined: pending.length };
}
