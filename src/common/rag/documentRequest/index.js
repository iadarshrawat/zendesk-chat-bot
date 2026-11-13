import { findProductIdentifier, isIdentityOnly } from '../../messaging/productReference/index.js';

const TYPES = new Set(['none', 'manual', 'safety_data_sheet', 'specification_sheet', 'product_page', 'document']);
const MANUAL = /\b(?:manuals?|user guides?|instruction guides?|instruction booklets?)\b|मैनुअल|निर्देश पुस्तिका/i;
const SAFETY_SHEET = /\b(?:sds|msds|(?:material )?safety data sheets?)\b/i;
const SPEC_SHEET = /\b(?:(?:product )?spec(?:ification)? sheets?|technical (?:data )?sheets?|tech sheets?|product data sheets?)\b/i;
const DOCUMENT = /\b(?:manuals?|guides?|booklets?|sds|msds|sheets?|documents?|documentation|pdfs?|urls?|links?|copies|copy|attachments?|product pages?)\b|मैनुअल|दस्तावेज़|लिंक/i;
const CONTENT_QUESTION = /\b(?:what|how|why|when|explain|summari[sz]e|interpret|meaning|describe|understand|clarify|matlab|samjha\w*|kya|kaise|kyun|kab)\b|\btell\s+(?:me|us)\s+about\b|क्या|कैसे|क्यों|कब|समझा|मतलब/i;
const DOCUMENT_STATEMENT = /\b(?:manual|guide|sds|sheet|document|pdf)\b.{0,25}\b(?:says?|states?|mentions?|recommends?|warns?|means?)\b/i;
const CONTENT_FROM_DOCUMENT = /\b(?:instructions?|steps?|directions?|warnings?|precautions?|controls?|details?|advice|summary)\b.{0,35}\b(?:in|from|according to|per)\b/i;
const DELIVERY_ACTION = /\b(?:send|share|give|provide|download|attach|email|find|fetch|show|need|want|looking for)\b/i;
const NEGATED_DELIVERY = /\b(?:do not|don't|dont|no need to|stop|rather than|instead of)\b.{0,25}\b(?:send|share|give|provide|download|attach|email|find|show)\b|\b(?:don't|do not|not)\s+(?:need|want)\b|\b(?:nahi|mat)\b.{0,20}\b(?:bhej\w*|chahiye|dena)\b/i;
const NEGATED_ARTIFACT = /\b(?:no|not|without)\s+(?:(?:the|a|an|any)\s+)?(?:(?:instruction|user|safety data|technical data|specification)\s+)?(?:manuals?|guides?|sds|msds|sheets?|documents?|pdfs?|links?|urls?)\b/gi;

function requestText(question) {
  // Negated delivery in one clause must not cancel a later positive request,
  // or turn "do not send the manual; explain the warning" into a download.
  return String(question || '').normalize('NFKC').replace(/[’‘]/g, "'")
    .split(/[,;.!?\n]+|\b(?:and|but|instead|lekin)\b/i)
    .filter(clause => !NEGATED_DELIVERY.test(clause) && !/(?:मैनुअल|दस्तावेज़|लिंक).{0,20}(?:नहीं|मत)/u.test(clause))
    .map(clause => clause.replace(NEGATED_ARTIFACT, ''))
    .join('; ');
}

function asksForDelivery(text) {
  if (/\b(?:what|where)\s+(?:is|are)\b.{0,50}\b(?:url|link)\b/i.test(text) ||
    /\bget\s+(?:(?:me|us|a|an|the|this|that|my|its|instruction|user)\s+)*(?:manual|guide|sds|msds|document|pdf|url|link|copy)\b/i.test(text)) return true;
  return text.split(';').some(clause => {
    const action = DELIVERY_ACTION.exec(clause);
    if (!action) return false;
    const object = clause.slice(action.index + action[0].length).split(/\b(?:so(?: that)?|because|in order to)\b/i)[0];
    const artifact = DOCUMENT.exec(object);
    const explanation = CONTENT_QUESTION.exec(object);
    // "Give me instructions from the manual" and "show how ..." ask for
    // information. A separate "send the manual" clause still requests it.
    return Boolean(artifact) && !CONTENT_FROM_DOCUMENT.test(object) && !DOCUMENT_STATEMENT.test(object) &&
      (!explanation || explanation.index > artifact.index || /\b(?:download|attach|email)\b/i.test(action[0]) ||
        /\bwhat you have\b/i.test(object));
  });
}

function identityContinuation(question, plan, state) {
  const text = String(question || '').replace(/\b(?:sorry|correction|actually|instead|i meant)\b/gi, '');
  const reference = findProductIdentifier(text);
  const pendingIdentity = /\b(?:what|which|provide|share|send|tell)\b.{0,80}\b(?:model|product|item|sku)\b/i.test(state.pendingQuestion || '');
  // Generation sees the updated case after its identity question was answered.
  // A normalized follow-up can retain that same existing document request;
  // the identity-only check still rejects every substantive new question.
  const normalizedFollowUp = plan.turnType === 'follow_up' &&
    normalizeDocumentRequest(plan.documentRequest) === previousDocument(state);
  return isIdentityOnly(text, reference) && (pendingIdentity || plan.turnType === 'correction' || normalizedFollowUp);
}

function previousDocument(conversationState) {
  // An explicit none clears old document intent. Legacy state without this
  // field can still recover a document from its original customer request.
  return Object.hasOwn(conversationState, 'requestedDocument')
    ? normalizeDocumentRequest(conversationState.requestedDocument)
    : explicitType(conversationState.activeRequest || '') || 'none';
}

function offeredDocument(history) {
  const turns = [...String(history).matchAll(/(?:^|\n)(?:Bot|Assistant):\s*/gi)];
  const last = turns.at(-1);
  const offered = last ? String(history).slice(last.index + last[0].length).split(/\n(?:User|Customer):/i)[0] : '';
  const safety = SAFETY_SHEET.test(offered);
  const specification = SPEC_SHEET.test(offered);
  if (safety !== specification) return safety ? 'safety_data_sheet' : 'specification_sheet';
  return explicitType(offered) || 'none';
}

function explicitType(text) {
  const matches = [[MANUAL, 'manual'], [SAFETY_SHEET, 'safety_data_sheet'], [SPEC_SHEET, 'specification_sheet']]
    .filter(([pattern]) => pattern.test(text)).map(([, type]) => type);
  return matches.length > 1 ? 'document' : matches[0] || null;
}

/** Resolve requests to deliver a document/link, separately from questions about its contents. */
export function resolveDocumentRequest(question, plan = {}, { history = '', conversationState = {} } = {}) {
  const text = requestText(question);
  const delivery = asksForDelivery(text);
  if (!text.trim() || (!delivery && (CONTENT_QUESTION.test(text) || DOCUMENT_STATEMENT.test(text) || CONTENT_FROM_DOCUMENT.test(text)))) {
    return 'none';
  }
  const explicit = explicitType(text);
  if (explicit) return explicit;
  const genericRequest = DOCUMENT.test(text) && (delivery ||
    /^(?:(?:please|a|the)\s+)?(?:documents?|documentation|pdfs?|urls?|links?|sheets?|product pages?)(?:\s+please)?[;\s]*$/i.test(text.trim()));
  if (plan.topicChanged) {
    return genericRequest ? /\bproduct pages?\b/i.test(text) ? 'product_page' : 'document' : 'none';
  }
  const previous = previousDocument(conversationState);
  if (previous !== 'none' && identityContinuation(question, plan, conversationState)) return previous;
  const refersBack = /\b(?:that|this|same|its|the)\s+(?:url|link|sheet|document|pdf)\b/i.test(text) ||
    /\b(?:send|share|give|provide|download)\s+(?:me\s+)?it\b/i.test(text);
  if (refersBack) {
    const offered = offeredDocument(history);
    if (offered !== 'none') return offered;
    if (previous !== 'none') return previous;
  }
  const searchAgain = /^(?:ok(?:ay|k)?[\s;]*)?(?:then\s+)?(?:please\s+)?(?:search(?: for it)?|find it|look it up)(?:\s+please)?[;\s]*$/i.test(text.trim());
  if (searchAgain) return previous;
  // A planner flag cannot create a customer request. With a real but untyped
  // document request, keep it generic rather than guessing manual versus SDS.
  return genericRequest ? /\bproduct pages?\b/i.test(text) ? 'product_page' : 'document' : 'none';
}

export function normalizeDocumentRequest(value) {
  return TYPES.has(value) ? value : 'none';
}

/** A missing URL for an already identified product is a lookup, not new customer intake. */
export function needsDocumentLookup(rag, question, context = {}) {
  const type = resolveDocumentRequest(question, rag.plan, context);
  const product = rag.plan.filters?.productName ||
    (!rag.plan.topicChanged && context.conversationState?.productReference) ||
    (rag.productIdentity?.status === 'resolved' && rag.productIdentity.products?.[0]?.productName);
  return type !== 'none' && Boolean(product) && !rag.plan.requiresProductIdentity && rag.productIdentity?.status !== 'ambiguous';
}
