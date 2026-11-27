const FIELDS = ['model', 'manufacturerBrand', 'productDescription', 'serialNumber', 'manufactureDate', 'purchaseDate', 'retailer', 'orderNumber', 'issue', 'country', 'priorClaimReference'];
const REQUIRED = ['model', 'issue', 'receipt', 'purchaseDate', 'retailer'];
const RETAINED_UPLOADS = 12;
const clean = (value, limit = 600) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const display = value => clean(value).replace(/[<>\[\]`*\r\n]/g, ' ');

export function warrantyCandidate(text, state = {}) {
  if (['collecting', 'ready_for_review'].includes(state.warranty?.status)) return true;
  // Plain policy/how-to questions can use the normal answer path directly.
  if (/^\s*(?:how\b|what(?:'s| is| are| do)\b|can you explain\b|tell me about\b)/i.test(String(text || ''))) return false;
  return /\b(?:warr?ant(?:y|ee)|warrenty|garant[ií]a|garantie|receipt|proof of purchase|claim|replace(?:ment)?|refund|repair)\b|वारंटी|गारंटी|waranty/i.test(String(text || ''));
}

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
    uploads: retainedUploads(value?.uploads)
  };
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
  return normalizeWarranty(state);
}

export function warrantySummary(state) {
  const labels = { model: 'Model', manufacturerBrand: 'Product brand', productDescription: 'Product', serialNumber: 'Serial/date code', manufactureDate: 'Manufacture date (not purchase date)',
    purchaseDate: 'Reported purchase date', retailer: 'Retailer', orderNumber: 'Order reference', issue: 'Reported issue', country: 'Country', priorClaimReference: 'Existing claim reference' };
  const lines = Object.entries(state.details).map(([key, fact]) => `- ${labels[key]}: ${display(fact.value)}`);
  const receipts = state.uploads.filter(file => file.kind === 'receipt' && file.readable);
  lines.push(`- Proof of purchase: ${receipts.length ? 'received for human verification' : state.unavailable.includes('receipt') ? 'customer cannot supply it; human review needed' : 'not yet readable/received'}`);
  for (const field of state.unavailable.filter(field => field !== 'receipt')) lines.push(`- ${labels[field] || field}: customer cannot supply it`);
  return lines.join('\n');
}

/** Deterministic progress: never approve coverage, invent a submission, or repeatedly demand unavailable proof. */
export function warrantyIntakeReply(input) {
  const state = normalizeWarranty(input);
  if (state.status === 'cancelled' || state.status === 'none') return null;
  const safety = /\b(?:smok\w*|sparks?|burning smell|melt\w*|electric shock|overheat\w*|caught fire)\b/i.test(state.details.issue?.value || '')
    ? 'Please stop using the product. If it is safe, disconnect its power. Do not open it, attempt repairs or cut its cord. If there is active fire or immediate danger, move away and contact local emergency services.\n\n' : '';
  let question;
  if (state.conflicts.length) {
    const item = state.conflicts[0];
    question = `The details differ for ${item.field}: “${display(item.earlier)}” and “${display(item.current)}”. Which is correct? Please explicitly confirm the correction; a reviewer will check it against the documents.`;
  } else if (!state.details.model && !state.unavailable.includes('model')) {
    question = 'Please share the product model, or upload a clear photo of the entire product label showing the model and manufacture/date code. If the label is missing or unreadable, tell me and describe the product.';
  } else if (!state.details.issue && !state.unavailable.includes('issue')) {
    question = 'What went wrong with the product, and which checks have you already tried? You can attach a photo of visible damage; please keep the product unaltered.';
  } else if (!state.uploads.some(file => file.kind === 'receipt' && file.readable) && !state.unavailable.includes('receipt')) {
    const failed = state.uploads.at(-1);
    const issue = failed?.failure ? 'I could not read the last file in this chat. ' :
      failed?.missingAreas ? `The last photo does not clearly show ${display(failed.missingAreas)}. ` : '';
    question = `${issue}Please upload a clear sales receipt or order-confirmation screenshot/PDF showing the retailer, purchase date and product. Include the item and date in the same image if possible. You may hide payment-card details. If you cannot obtain proof of purchase, tell me so our team can review what is available.`;
  } else if (!state.details.purchaseDate && !state.unavailable.includes('purchaseDate')) {
    question = 'What was the purchase date? I could not read a clear purchase date from the information received. The date on a product label is a manufacture date, not proof of when you bought it. If you do not know, tell me.';
  } else if (!state.details.retailer && !state.unavailable.includes('retailer')) {
    question = 'Which retailer or seller did you buy it from? I could not read that detail from the information received. If you do not know, tell me.';
  }
  if (question) {
    state.status = 'collecting';
    return { state, result: { status: 'clarify', reply: `${safety}I can help prepare the warranty details for human review.\n\n${question}`,
      pendingQuestion: question, informationNeeded: 'customer', offerAgent: false, backendWorkflow: 'warranty_intake', sourceLabels: [] } };
  }
  state.status = 'ready_for_review';
  return { state, result: { status: 'conversation', reply: `${safety}Here are the warranty details collected in this chat:\n\n${warrantySummary(state)}\n\nA human must review the receipt, product details and applicable warranty terms before confirming coverage or a repair, replacement or refund. A claim has not yet been submitted or approved. Please keep the product unaltered and do not cut its cord or ship it unless the reviewer gives you product-specific instructions. You can continue asking about warranty steps here while arranging that review.`,
    pendingQuestion: null, informationNeeded: 'none', offerAgent: true, backendWorkflow: 'warranty_review', sourceLabels: [] } };
}
