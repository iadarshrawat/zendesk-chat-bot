const TYPES = new Set(['none', 'manual', 'safety_data_sheet', 'specification_sheet', 'product_page', 'document']);
const MANUAL = /\b(?:manuals?|user guides?|instruction guides?|instruction booklets?)\b/i;
const SAFETY_SHEET = /\b(?:sds|msds|(?:material )?safety data sheets?)\b/i;
const SPEC_SHEET = /\b(?:(?:product )?spec(?:ification)? sheets?|technical (?:data )?sheets?|tech sheets?|product data sheets?)\b/i;

function explicitType(text) {
  const matches = [[MANUAL, 'manual'], [SAFETY_SHEET, 'safety_data_sheet'], [SPEC_SHEET, 'specification_sheet']]
    .filter(([pattern]) => pattern.test(text)).map(([, type]) => type);
  return matches.length > 1 ? 'document' : matches[0] || null;
}

/** Preserve the document the customer actually requests, including brief follow-ups. */
export function resolveDocumentRequest(question, plan = {}, { history = '', conversationState = {} } = {}) {
  const text = String(question || '');
  const explicit = explicitType(text);
  if (explicit) return explicit;
  if (/\b(?:that|this|same|the) sheet\b/i.test(text)) {
    const turns = [...String(history).matchAll(/(?:^|\n)(?:Bot|Assistant):\s*/gi)];
    const last = turns.at(-1);
    const offered = last ? String(history).slice(last.index + last[0].length).split(/\n(?:User|Customer):/i)[0] : '';
    const safety = SAFETY_SHEET.test(offered);
    const specification = SPEC_SHEET.test(offered);
    if (safety !== specification) return safety ? 'safety_data_sheet' : 'specification_sheet';
  }
  if (TYPES.has(plan.documentRequest) && plan.documentRequest !== 'none') return plan.documentRequest;
  const previous = conversationState.requestedDocument && conversationState.requestedDocument !== 'none'
    ? conversationState.requestedDocument : explicitType(conversationState.activeRequest || '');
  const refersBack = /\b(?:that|this|same|its|the)\s+(?:url|link|sheet|document)\b/i.test(text) ||
    /^(?:ok(?:ay|k)?[,.!\s]*)?(?:then\s+)?(?:please\s+)?(?:search|find it|look it up)\b/i.test(text);
  if (!plan.topicChanged && refersBack && TYPES.has(previous) && previous !== 'none') return previous;
  return 'none';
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
