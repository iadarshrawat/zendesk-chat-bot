import { normalizeDocumentRequest } from '../../rag/documentRequest/index.js';
import { normalizeWarranty } from '../warranty/index.js';
import { normalizeDialog, updateDialog } from '../dialog/index.js';
import { normalizeOrder } from '../orders/index.js';

const DEFAULT_TEXT_LIMIT = 1_200;
const COMPARISON_TEXT_LIMIT = 20_000;
const MAX_FACTS = 24;
const PRODUCT_IDENTITY_QUESTION = /\b(?:what|which)\b.{0,80}\b(?:model|product|item|sku)\b|\b(?:provide|share|send|tell)\b.{0,80}\b(?:model|product name|item|sku)\b/i;

function cleanText(value, limit = DEFAULT_TEXT_LIMIT) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeForComparison(value) {
  return cleanText(value, COMPARISON_TEXT_LIMIT).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

function referencePattern(reference) {
  const escaped = cleanText(reference, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return escaped ? new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu') : null;
}

export function hasCustomerProductReference(text, reference) {
  return referencePattern(reference)?.test(String(text || '')) || false;
}

export function isProductIdentityQuestion(text) {
  return PRODUCT_IDENTITY_QUESTION.test(String(text || ''));
}

/** Apply a customer-confirmed product correction without rewriting quoted facts. */
export function correctConversationProduct(previous, productReference) {
  const state = normalizeConversationState(previous);
  const next = cleanText(productReference, 200);
  const oldPattern = referencePattern(state.productReference);
  if (next && oldPattern && normalizeForComparison(next) !== normalizeForComparison(state.productReference)) {
    state.activeRequest = state.activeRequest.replace(oldPattern, () => next);
    state.facts = state.facts.filter(fact => {
      oldPattern.lastIndex = 0;
      return !oldPattern.test(fact.value);
    });
  }
  if (next) state.productReference = next;
  return state;
}

/**
 * Normalize and bound the saved customer case fields used by later turns.
 * @param {*} value - Saved case state to validate; invalid values become empty state.
 * @returns {Object} The normalized case state without mutating the supplied object.
 */
export function normalizeConversationState(value = {}) {
  const state = value && typeof value === 'object' ? value : {};
  const facts = Array.isArray(state.facts) ? state.facts : [];

  return {
    activeRequest: cleanText(state.activeRequest),
    productReference: cleanText(state.productReference, 200),
    pendingQuestion: cleanText(state.pendingQuestion, 800),
    requestedDocument: normalizeDocumentRequest(state.requestedDocument),
    warranty: normalizeWarranty(state.warranty),
    dialog: normalizeDialog(state.dialog),
    order: normalizeOrder(state.order),
    facts: facts
      .filter(fact => fact && typeof fact.key === 'string' && typeof fact.value === 'string' && typeof fact.evidence === 'string')
      .slice(-MAX_FACTS)
      .map(fact => ({
        key: cleanText(fact.key, 64),
        value: cleanText(fact.value, 300),
        evidence: cleanText(fact.evidence, 600),
        messageId: cleanText(fact.messageId, 128)
      }))
  };
}

// Facts must quote the current customer's actual words. Inferences such as
// retailer authorization and policy eligibility never become customer facts.
/**
 * Update saved case context from the current message and validated reply while respecting topic changes.
 * @param {Object} previous - Saved case state from the preceding turn.
 * @param {string} question - Current customer question.
 * @param {Object} plan - Normalized retrieval plan.
 * @param {Object} answer - Validated reply status, text, and pending question.
 * @param {string|null} messageId - Customer message ID attached to retained facts.
 * @returns {Object} The next normalized conversation state.
 */
export function updateConversationState(previous, question, plan = {}, answer = {}, messageId = null) {
  if (answer.backendWorkflow === 'product_scope') return normalizeConversationState(previous);
  const correction = plan.turnType === 'correction' && Boolean(previous?.activeRequest);
  const topicChanged = plan.topicChanged === true && !correction;
  // An unrelated product question resets retrieval context, but must not erase
  // receipt evidence already collected for a separate pending human review.
  let state = normalizeConversationState(topicChanged
    ? { warranty: previous?.warranty, dialog: previous?.dialog, order: previous?.order } : previous);
  const productReference = cleanText(plan.filters?.productName, 200);
  // A correction must be in the current customer's words, not a model's guess
  // or a stale value copied from older case facts.
  const currentProductSupplied = productReference && hasCustomerProductReference(question, productReference);
  if (correction && currentProductSupplied) state = correctConversationProduct(state, productReference);

  if (topicChanged || !state.activeRequest) {
    state.activeRequest = cleanText(question);
  }

  const normalizedQuestion = normalizeForComparison(question);
  const factsByKey = new Map(state.facts.map(fact => [fact.key, fact]));

  for (const fact of Array.isArray(plan.caseFacts) ? plan.caseFacts : []) {
    const key = cleanText(fact?.key, 64)
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_');
    const value = cleanText(fact?.value, 300);
    const evidence = cleanText(fact?.evidence, 600);
    const normalizedEvidence = normalizeForComparison(evidence);

    const evidenceAppearsInQuestion = normalizedQuestion.includes(normalizedEvidence);
    const valueAppearsInEvidence = normalizedEvidence.includes(normalizeForComparison(value));

    if (!key || !value || !evidence || !evidenceAppearsInQuestion || !valueAppearsInEvidence) {
      continue;
    }

    factsByKey.set(key, { key, value, evidence, messageId });
  }

  state.facts = [...factsByKey.values()].slice(-MAX_FACTS);

  const customerEvidence = [question, ...state.facts.map(fact => fact.evidence)].join('\n');
  if (productReference && hasCustomerProductReference(customerEvidence, productReference)) {
    state.productReference = productReference;
  }
  if (topicChanged && !productReference) {
    state.productReference = '';
  }

  state.pendingQuestion =
    answer.status === 'clarify' ? cleanText(answer.pendingQuestion || answer.reply, 800) : cleanText(answer.pendingQuestion, 800);
  state.requestedDocument = normalizeDocumentRequest(plan.documentRequest);
  // Only a delivered reply changes the streaks; a pre-generation preview keeps them.
  state.dialog = updateDialog(state.dialog, answer.reply ? answer : {}, { question, topicChanged });

  return state;
}

/** Present current customer facts and corrections to generation before the reply is persisted. */
export function prepareCurrentConversationState(previous, question, plan = {}) {
  const prior = normalizeConversationState(previous);
  const current = updateConversationState(prior, question, plan, { status: 'conversation' });
  const topicChanged = plan.topicChanged === true && plan.turnType !== 'correction';
  const suppliedIdentity = hasCustomerProductReference(question, plan.filters?.productName);
  if (!topicChanged && !(suppliedIdentity && isProductIdentityQuestion(prior.pendingQuestion))) {
    // Keep the previous question as context for interpreting a brief answer;
    // the generated answer decides whether another detail is actually needed.
    current.pendingQuestion = prior.pendingQuestion;
  }
  return current;
}

/**
 * Resolve a short follow-up from retained case context using the existing conservative rules.
 * @param {string} question - Current customer question.
 * @param {string} history - Earlier conversation text.
 * @param {Object} state - Current conversation or pipeline state.
 * @returns {string} The fallback retrieval question.
 */
export function contextualFallbackQuery(question, history = '', state = {}) {
  const memory = normalizeConversationState(state);
  if (!history && !memory.activeRequest && !memory.pendingQuestion) {
    return String(question).slice(0, 1000);
  }

  const context = [
    memory.activeRequest && `Active customer request: ${memory.activeRequest.slice(0, 250)}`,
    memory.productReference && `Customer product: ${memory.productReference}`,
    memory.requestedDocument !== 'none' && `Requested document: ${memory.requestedDocument}`,
    memory.pendingQuestion && `Assistant asked: ${memory.pendingQuestion.slice(0, 250)}`,
    !memory.activeRequest && history && `Recent conversation: ${String(history).slice(-450)}`
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 900);

  return `${context}\nLatest customer message: ${String(question).slice(0, 600)}`;
}
