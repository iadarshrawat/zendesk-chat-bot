const FIELDS = ['model', 'manufacturerBrand', 'productDescription', 'serialNumber', 'manufactureDate', 'purchaseDate', 'retailer', 'orderNumber', 'issue', 'country', 'priorClaimReference'];
const REQUIRED = ['model', 'issue', 'receipt', 'purchaseDate', 'retailer'];
const RETAINED_UPLOADS = 12;
const clean = (value, limit = 600) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const display = value => clean(value).replace(/[<>\[\]`*\r\n]/g, ' ');

const MAX_FIELD_ASKS = 2;
const CLAIM_LANGUAGE = /\b(?:warr?ant(?:y|ee)|warrenty|garant[ií]a|garantie|receipt|proof of purchase|claim|refund|repair)\b|वारंटी|गारंटी|waranty/i;
const REPLACEMENT_LANGUAGE = /\breplac(?:e|ed|ing|ement)\b/i;
const DEFECT_LANGUAGE =
  /\b(?:broke|broken|stopped working|not working|doesn'?t work|does not work|won'?t (?:turn on|work|heat|start|power)|defect\w*|damaged|faulty|dead|no heat|not heating|overheat\w*)\b/i;
// Purchase/availability questions and spare-part sourcing are not warranty claims.
const NOT_A_CLAIM =
  /\b(?:discontinu\w*|out of stock|in stock|back in stock|still (?:sell|make|available)|where (?:can|do) i (?:buy|get|find|purchase)|buy (?:another|a new|one)|replacement parts?|spare parts?|parts? for)\b/i;

export function warrantyCandidate(text, state = {}) {
  if (['collecting', 'ready_for_review'].includes(state.warranty?.status)) return true;
  const value = String(text || '');
  // Plain policy/how-to questions can use the normal answer path directly.
  if (/^\s*(?:how\b|what(?:'s| is| are| do)\b|can you explain\b|tell me about\b)/i.test(value)) return false;
  if (CLAIM_LANGUAGE.test(value)) return true;
  // "Replace" alone is ambiguous: a defective unit replacement is a claim, but
  // "is it discontinued, I'd like to replace it" or "replacement part" is not.
  return REPLACEMENT_LANGUAGE.test(value) && DEFECT_LANGUAGE.test(value) && !NOT_A_CLAIM.test(value);
}

const NOT_AVAILABLE_ANSWER =
  /\b(?:don'?t know|do not know|not sure|no idea|don'?t have (?:it|one|that|the)|do not have (?:it|one|that|the)|(?:lost|misplaced|threw away|thrown away) (?:it|the receipt|my receipt)|can'?t find|cannot find|can'?t remember|cannot remember|don'?t remember|no receipt)\b/i;
const NON_ANSWER = /^(?:yes|no|ok(?:ay)?|sure|thanks?|thank you|hi|hello|hey|agent|human|help|please)\b[.!\s]*$/i;

function comparableValue(field, value) {
  const text=clean(value).toLowerCase().replace(/\s+/g,' ');
  if (field === 'model') return text.replace(/[^a-z0-9]/g,'');
  if (field === 'purchaseDate' && (/^\d{4}-\d{2}-\d{2}$/.test(text) ||
    /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2},? \d{4}$/.test(text))) {
    const date=Date.parse(text);
    if (Number.isFinite(date)) return new Date(date).toISOString().slice(0,10);
  }
  return text;
}

function retainedUploads(value) {
  const uploads = Array.isArray(value) ? value.filter(file => file && typeof file === 'object') : [];
  const latestReceipt = uploads.findLast(file => file.kind === 'receipt' && file.readable === true && !file.failure);
  const recent = uploads.slice(-RETAINED_UPLOADS);
  // Keep purchase proof after later photos push it out of the recent history.
  if (latestReceipt && !recent.includes(latestReceipt)) recent[0] = latestReceipt;
  return recent.map(file => ({
    messageId: clean(file.messageId, 128), name: clean(file.name, 200),
    uploadIndex: Number.isInteger(file.uploadIndex) && file.uploadIndex >= 0 ? file.uploadIndex : null,
    kind: ['receipt', 'label', 'damage', 'other'].includes(file.kind) ? file.kind : 'other',
    readable: file.readable === true && !file.failure, summary: clean(file.summary, 1200),
    missingAreas: clean(file.missingAreas), failure: clean(file.failure, 100)
  }));
}

export function normalizeWarranty(value = {}) {
  const details = {};
  for (const key of FIELDS) {
    const fact = value?.details?.[key];
    if (clean(fact?.value) && ['text', 'image'].includes(fact.source)) details[key] = {
      value: clean(fact.value), evidence: clean(fact.evidence), source: fact.source, messageId: clean(fact.messageId, 128)
    };
  }
  return {
    status: ['collecting', 'ready_for_review', 'cancelled'].includes(value?.status) ? value.status : 'none',
    details,
    unavailable: [...new Set((Array.isArray(value?.unavailable) ? value.unavailable : []).filter(key => REQUIRED.includes(key)))],
    conflicts: (Array.isArray(value?.conflicts) ? value.conflicts : []).filter(item => FIELDS.includes(item?.field))
      .slice(-10).map(item => ({ field: item.field, earlier: clean(item.earlier), current: clean(item.current) })),
    uploads: retainedUploads(value?.uploads),
    // How often each intake question was asked; caps the loop for details a customer cannot give.
    asked: Object.fromEntries(Object.entries(value?.asked && typeof value.asked === 'object' ? value.asked : {})
      .filter(([key, count]) => ASKABLE.includes(key) && Number.isInteger(count) && count > 0)
      .map(([key, count]) => [key, Math.min(count, 9)])),
    lastAsked: ASKABLE.includes(value?.lastAsked) ? value.lastAsked : ''
  };
}

const ASKABLE = [...REQUIRED, ...FIELDS.map(field => `conflict_${field}`)];

/**
 * Record a short, direct answer to the intake question we just asked when the
 * extractor returned nothing for it (an outage, or a terse reply like "Walmart").
 */
function applyDirectAnswer(state, text, factsFromMessage) {
  const field = state.lastAsked;
  const answer = clean(text, 300).replace(/\s+/g, ' ');
  if (!field || field.startsWith('conflict_') || !answer || /[?？]/.test(answer) || NON_ANSWER.test(answer)) return;
  if (state.details[field] || factsFromMessage.has(field) || state.unavailable.includes(field)) return;
  if (NOT_AVAILABLE_ANSWER.test(answer)) {
    state.unavailable.push(field);
    return;
  }
  const accepts = {
    retailer: answer.length <= 60 && /\p{L}/u.test(answer) && answer.split(' ').length <= 6,
    issue: answer.length >= 8 && answer.split(' ').length >= 2,
    model: /^[a-z0-9][a-z0-9 ._/-]{2,30}$/i.test(answer) && /\d/.test(answer)
  };
  if (accepts[field]) state.details[field] = { value: answer, evidence: answer, source: 'text', messageId: '' };
}

/** Customer words and high-confidence file observations remain unverified intake, never policy evidence. */
export function mergeWarrantyEvidence(previous, extraction, { text, customerHistory = '', messageId, files = [] }) {
  const state = normalizeWarranty(previous);
  if (extraction.intent === 'cancel') state.status = 'cancelled';
  else if (extraction.intent === 'claim') state.status = 'collecting';
  const quotedCustomerText = `${customerHistory}\n${text}`.toLowerCase();
  for (const file of files) {
    const observation = (Array.isArray(extraction.uploads) ? extraction.uploads : []).find(item => item?.index === file.index);
    const sameFile = item => item.messageId === messageId &&
      (item.uploadIndex === null ? item.name === file.name : item.uploadIndex === file.index);
    // A retry of a previously inspected upload cannot erase readable proof.
    if (state.uploads.some(item => sameFile(item) && item.kind === 'receipt' && item.readable) &&
      (file.failure || observation?.kind !== 'receipt' || observation?.readable !== true)) continue;
    state.uploads = state.uploads.filter(item => !sameFile(item));
    state.uploads.push({ messageId, name: file.name, uploadIndex: file.index,
      kind: file.failure ? 'other' : observation?.kind,
      readable: !file.failure && observation?.readable === true,
      summary: !file.failure ? observation?.summary : '',
      missingAreas: observation?.missingAreas, failure: file.failure || '' });
  }
  for (const fact of Array.isArray(extraction.facts) ? extraction.facts : []) {
    if (!FIELDS.includes(fact?.field) || !clean(fact.value) || !clean(fact.evidence) || fact.confidence !== 'high') continue;
    if (fact.source === 'text' && (!quotedCustomerText.includes(clean(fact.evidence).toLowerCase()) ||
      !clean(fact.evidence).toLowerCase().includes(clean(fact.value).toLowerCase()))) continue;
    if (fact.source === 'image' && !files.some(file => !file.failure && file.index === fact.uploadIndex)) continue;
    if (!['text', 'image'].includes(fact.source)) continue;
    const old = state.details[fact.field];
    const next = { value: clean(fact.value), evidence: clean(fact.evidence), source: fact.source, messageId };
    const explicitCorrection = fact.correction === true && fact.source === 'text' &&
      String(text).toLowerCase().includes(clean(fact.evidence).toLowerCase());
    if (old && comparableValue(fact.field, old.value) !== comparableValue(fact.field, next.value) && !explicitCorrection) {
      state.conflicts = [...state.conflicts.filter(item => item.field !== fact.field), { field: fact.field, earlier: old.value, current: next.value }];
    } else {
      state.details[fact.field] = next;
      if (explicitCorrection) state.conflicts = state.conflicts.filter(item => item.field !== fact.field);
      state.unavailable = state.unavailable.filter(key => key !== fact.field);
    }
  }
  for (const item of Array.isArray(extraction.unavailable) ? extraction.unavailable : []) {
    if (REQUIRED.includes(item.field) && clean(item.evidence) && String(text).toLowerCase().includes(clean(item.evidence).toLowerCase())) {
      state.unavailable.push(item.field);
    }
  }
  if (!['information', 'new_topic', 'cancel'].includes(extraction.intent) && !files.length) {
    const factsFromMessage = new Set((Array.isArray(extraction.facts) ? extraction.facts : []).map(fact => fact?.field));
    applyDirectAnswer(state, text, factsFromMessage);
    if (state.details[state.lastAsked] && !state.details[state.lastAsked].messageId) state.details[state.lastAsked].messageId = messageId;
  }
  return normalizeWarranty(state);
}

export function warrantySummary(state) {
  const labels = { model: 'Model', manufacturerBrand: 'Product brand', productDescription: 'Product', serialNumber: 'Serial/date code', manufactureDate: 'Manufacture date (not purchase date)',
    purchaseDate: 'Reported purchase date', retailer: 'Retailer', orderNumber: 'Order reference', issue: 'Reported issue', country: 'Country', priorClaimReference: 'Existing claim reference' };
  const lines = Object.entries(state.details).map(([key, fact]) => `- ${labels[key]}: ${display(fact.value)}`);
  const receipts = state.uploads.filter(file => file.kind === 'receipt' && file.readable);
  lines.push(`- Proof of purchase: ${receipts.length ? 'received for human verification' : state.unavailable.includes('receipt') ? 'customer cannot supply it; human review needed' : 'not yet readable/received'}`);
  for (const field of state.unavailable.filter(field => field !== 'receipt')) lines.push(`- ${labels[field] || field}: customer cannot supply it`);
  for (const item of state.conflicts) {
    lines.push(`- ${labels[item.field] || item.field}: customer gave “${display(item.earlier)}” and “${display(item.current)}”; reviewer to confirm`);
  }
  return lines.join('\n');
}

/**
 * Pick the next missing intake detail. A detail already asked MAX_FIELD_ASKS times
 * is treated as unavailable, so a human reviews what exists instead of the bot looping.
 * @param {Object} state - Normalized warranty intake; unavailable is updated in place.
 * @returns {{field: string, question: string}|null} Next question, or null when review can start.
 */
function nextIntakeQuestion(state) {
  const exhausted = key => (state.asked[key] || 0) >= MAX_FIELD_ASKS;
  const conflict = state.conflicts.find(item => !exhausted(`conflict_${item.field}`));
  if (conflict) {
    return { field: `conflict_${conflict.field}`,
      question: `The details differ for ${conflict.field}: “${display(conflict.earlier)}” and “${display(conflict.current)}”. Which is correct? Please explicitly confirm the correction; a reviewer will check it against the documents.` };
  }
  const hasReceipt = state.uploads.some(file => file.kind === 'receipt' && file.readable);
  const missing = { model: !state.details.model, issue: !state.details.issue, receipt: !hasReceipt,
    purchaseDate: !state.details.purchaseDate, retailer: !state.details.retailer };
  for (const field of REQUIRED) {
    if (!missing[field] || state.unavailable.includes(field)) continue;
    if (exhausted(field)) {
      state.unavailable.push(field);
      continue;
    }
    return { field, question: intakeQuestion(field, state) };
  }
  return null;
}

function intakeQuestion(field, state) {
  if (field === 'model') {
    return 'Please share the product model, or upload a clear photo of the entire product label showing the model and manufacture/date code. If the label is missing or unreadable, tell me and describe the product.';
  }
  if (field === 'issue') {
    return 'What went wrong with the product, and which checks have you already tried? You can attach a photo of visible damage; please keep the product unaltered.';
  }
  if (field === 'receipt') {
    const failed = state.uploads.at(-1);
    const issue = failed?.failure ? 'I could not read the last file in this chat. ' :
      failed?.missingAreas ? `The last photo does not clearly show ${display(failed.missingAreas)}. ` : '';
    return `${issue}Please upload a clear sales receipt or order-confirmation screenshot/PDF showing the retailer, purchase date and product. Include the item and date in the same image if possible. You may hide payment-card details. If you cannot obtain proof of purchase, tell me so our team can review what is available.`;
  }
  if (field === 'purchaseDate') {
    return 'What was the purchase date? I could not read a clear purchase date from the information received. The date on a product label is a manufacture date, not proof of when you bought it. If you do not know, tell me.';
  }
  return 'Which retailer or seller did you buy it from? I could not read that detail from the information received. If you do not know, tell me.';
}

/** Deterministic progress: never approve coverage, invent a submission, or repeatedly demand unavailable proof. */
export function warrantyIntakeReply(input) {
  const state = normalizeWarranty(input);
  if (state.status === 'cancelled' || state.status === 'none') return null;
  const safety = /\b(?:smok\w*|sparks?|burning smell|melt\w*|electric shock|overheat\w*|caught fire)\b/i.test(state.details.issue?.value || '')
    ? 'Please stop using the product. If it is safe, disconnect its power. Do not open it, attempt repairs or cut its cord. If there is active fire or immediate danger, move away and contact local emergency services.\n\n' : '';
  const next = nextIntakeQuestion(state);
  if (next) {
    state.status = 'collecting';
    state.asked[next.field] = (state.asked[next.field] || 0) + 1;
    state.lastAsked = next.field;
    // A repeat of the same question acknowledges the earlier attempt instead of reading like a loop.
    const intro = state.asked[next.field] > 1
      ? 'Thanks. I still need one detail before our team reviews this; if you do not have it, just say so and I will continue without it.'
      : 'I can help prepare the warranty details for human review.';
    return { state, result: { status: 'clarify', reply: `${safety}${intro}\n\n${next.question}`,
      pendingQuestion: next.question, informationNeeded: 'customer', offerAgent: false, backendWorkflow: 'warranty_intake', sourceLabels: [] } };
  }
  state.lastAsked = '';
  state.status = 'ready_for_review';
  return { state, result: { status: 'conversation', reply: `${safety}Here are the warranty details collected in this chat:\n\n${warrantySummary(state)}\n\nA human must review the receipt, product details and applicable warranty terms before confirming coverage or a repair, replacement or refund. A claim has not yet been submitted or approved. Please keep the product unaltered and do not cut its cord or ship it unless the reviewer gives you product-specific instructions. You can continue asking about warranty steps here while arranging that review.`,
    pendingQuestion: null, informationNeeded: 'none', offerAgent: true, backendWorkflow: 'warranty_review', sourceLabels: [] } };
}
