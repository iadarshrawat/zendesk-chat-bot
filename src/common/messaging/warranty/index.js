const FIELDS = ['model', 'manufacturerBrand', 'productDescription', 'serialNumber', 'manufactureDate', 'purchaseDate', 'retailer', 'orderNumber', 'issue', 'country', 'priorClaimReference'];
const REQUIRED = ['model', 'issue', 'receipt', 'purchaseDate', 'retailer'];
const RETAINED_UPLOADS = 12;
const clean = (value, limit = 600) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const display = value => clean(value).replace(/[<>\[\]`*\r\n]/g, ' ');

const MAX_FIELD_ASKS = 2;
const CLAIM_LANGUAGE = /\b(?:warr?ant(?:y|ee)|warrenty|garant[ií]a|garantie|receipt|proof of purchase|claim|refund|repair)\b|वारंटी|गारंटी|waranty/i;
const REPLACEMENT_LANGUAGE = /\breplac(?:e|ed|ing|ement)\b|\b(?:need|want|send me|get)\s+(?:a\s+)?new\s+one\b|\bexchange\b/i;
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
  // The defect may have been described earlier in the chat ("stopped working" ... "I need a replacement!!").
  return REPLACEMENT_LANGUAGE.test(value) && !NOT_A_CLAIM.test(value) &&
    (DEFECT_LANGUAGE.test(value) || DEFECT_LANGUAGE.test(String(state.activeRequest || '')));
}

const OWN_WARRANTY_CHECK =
  /\b(?:validate|verify|check|confirm|register|activate|set up|file|start|open|make|submit)\b[^.?!]{0,30}\bwarr?ant(?:y|ee)\b|\b(?:is|are)\s+(?:it|my|this|the|mine)\b[^.?!]{0,40}\b(?:still\s+)?(?:under|covered by|in)\s+warr?ant(?:y|ee)\b|\bwarr?ant(?:y|ee)\s+(?:status|check|validation|registration|claim)\b/i;

/** The customer wants their own product's warranty checked or claimed, not general policy information. */
export function checksOwnWarranty(text) {
  return OWN_WARRANTY_CHECK.test(String(text || ''));
}

const BUY_PART =
  /\b(?:just|only|rather)?\s*(?:want|like|need|looking|trying)\s+to\s+(?:buy|purchase|order)\b|\b(?:buy|purchase|order)\s+(?:a\s+|an\s+|the\s+)?(?:new\s+)?(?:replacement\s+)?(?:parts?|elements?|bulbs?|lamps?|remotes?|filters?|knobs?|switch(?:es)?|cords?|bases?|pieces?)\b|\bhow much\b[^.?!]{0,30}\b(?:parts?|elements?|bulbs?|lamps?|remotes?|filters?|knobs?|switch(?:es)?|cords?|bases?|pieces?)\b/i;

/** The customer wants to buy a part rather than pursue a warranty claim. */
export function wantsToBuyPart(text) {
  return BUY_PART.test(String(text || ''));
}

const NOT_AVAILABLE_ANSWER =
  /\b(?:don'?t know|do not know|not sure|no idea|don'?t have (?:it|one|that|the)|do not have (?:it|one|that|the)|(?:lost|misplaced|threw away|thrown away) (?:it|the receipt|my receipt)|can'?t find|cannot find|can'?t remember|cannot remember|don'?t remember|no receipt)\b/i;
const NON_ANSWER = /^(?:yes|no|ok(?:ay)?|sure|thanks?|thank you|hi|hello|hey|agent|human|help|please)\b[.!\s]*$/i;
const KNOWN_RETAILER =
  /\b(amazon(?:\.com)?|walmart(?:\.com)?|home depot|lowe'?s|target|costco|menards|tractor supply|ace hardware|ebay|wayfair|best buy|sam'?s club|meijer|kroger|fleet farm|true value|harbor freight|bj'?s|rural king|big lots|kohl'?s|qvc|hsn|overstock|temu)\b/i;
const HEDGE = /\b(?:i\s+(?:think|believe|guess)|probably|maybe|perhaps|not (?:100% )?sure|i'?m not certain)\b/i;
// "I think it was purchased from Amazon" -> "Amazon"
const RETAILER_PREFIX =
  /^(?:(?:i\s+(?:think|believe|guess)|probably|maybe|perhaps)[,\s]+)?(?:(?:it|i|we)\s+)?(?:(?:was|were)\s+)?(?:(?:purchas\w*|bought|ordered|got)\s+(?:it\s+|them\s+)?)?(?:from|at|on|through|via)\s+/i;
const DATE_ANSWER =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{2,4})?\b|\b(?:19|20)\d{2}\b|\b(?:\d+|a|an|one|two|three|four|five|six|several|few)\s+(?:days?|weeks?|months?|years?)\s+ago\b|\blast\s+(?:week|month|year|winter|summer|fall|autumn|spring|christmas)\b/i;
// "Let me check", "I'll look for it", "give me a minute": the answer is coming, it is not missing.
const DEFERRAL =
  /^(?:(?:ok(?:ay)?|sure|yes|yeah|alright|hmm+|um+|hold on|wait)[,.!\s]+)?(?:(?:let me|lemme|i(?:'ll| will| need to| have to|'m going to| am going to| gotta| can)|i(?:'m| am) (?:going to |gonna )?(?:checking|looking|searching))\s+(?:(?:go|try to|quickly|first|now)\s+)?(?:check|look|find|search|dig|get|grab|see|upload|send|take|locate|pull|get back)\b|(?:give me|need|wait)\s+(?:a|one)\s+(?:sec(?:ond)?|moment|min(?:ute)?|bit)\b|(?:hold on|one (?:sec(?:ond)?|moment|min(?:ute)?)|just a (?:sec(?:ond)?|moment|min(?:ute)?)|brb)\b)[^?]{0,50}$/i;
// "Where do I find the information you need" is a question about the pending detail, not an answer.
const WHERE_TO_FIND =
  /\b(?:where|how)\b[^.?!]{0,40}\b(?:find|get|look|locate|see|check|obtain)\b|\bwhat (?:do you mean|is (?:a|the) (?:model|receipt|retailer|purchase date))\b/i;
// What the "where do I find ..." question is about: the pending detail, not a product to buy.
const FIND_TARGET =
  /\b(?:it|that|this|those|them|info(?:rmation)?|details?|receipts?|proof|invoice|date|model|number|label|serial|retailer|store|seller|order|what you (?:need|want|asked))\b/i;
const QUESTION_START = /^(?:where|what|how|why|when|which|who|can|could|do|does|is|are|should|would|will)\b/i;
// "So send email instead", "just email me": continue with a person by email rather than more questions here.
const PREFERS_EMAIL =
  /\b(?:send|use|do|continue|handle|contact me|reach me)\b[^.?!]{0,20}\b(?:by |via |through |over |an? )?e-?mail\b|\be-?mail\s+(?:me|instead|it(?: to you)?)\b/i;
const NO_EMAIL = /\b(?:no|don'?t have|do not have|without|can'?t use|cannot use)\b[^.?!]{0,15}\be-?mail\b/i;
// "Lost proof of purchase" says nothing about the date or the store: only the pending question,
// or wording about that detail, can mark it as something the customer cannot supply.
const UNAVAILABLE_TOPIC = {
  model: /\b(?:model|label|sticker|tag|serial)\b/i,
  issue: /\b(?:issue|problem|wrong|fault)\b/i,
  receipt: /\b(?:receipts?|proof|invoice|paperwork|bill|confirmation|documents?)\b/i,
  purchaseDate: /\b(?:date|when|day|month|year|how long ago)\b/i,
  retailer: /\b(?:retailer|store|shop|seller|website|where (?:i|we) (?:bought|got|purchased|ordered))\b/i
};
const HEDGED_FIELDS = ['retailer', 'purchaseDate', 'country'];
// "Cannot supply" needs the customer's own words of lack; "#CZ2798" or "send email instead" are not that.
const LACK_WORDING =
  /\b(?:no|not|none|nope|never|don'?t|do not|didn'?t|did not|doesn'?t|haven'?t|have not|hasn'?t|wasn'?t|weren'?t|isn'?t|can'?t|cannot|couldn'?t|unable|unavailable|lost|misplaced|threw|thrown|missing|without|unknown|idk|forgot|forget|gone|gift(?:ed)?|n\/a|nahi|nahin)\b|नहीं/i;

/** The customer is going to look for the detail we asked for ("let me check"). */
export function defersAnswer(text) {
  const value = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  return value.length <= 90 && DEFERRAL.test(value);
}

/** The customer asks where to find the detail we asked for, instead of answering it. */
export function asksWhereToFind(text) {
  const value = String(text || '').trim();
  return value.length <= 160 && WHERE_TO_FIND.test(value) && FIND_TARGET.test(value) && !wantsToBuyPart(value);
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
    // Details the customer has not given yet but asked us to move on without (not "cannot supply").
    skipped: [...new Set((Array.isArray(value?.skipped) ? value.skipped : []).filter(key => REQUIRED.includes(key)))],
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
  // "Let me check" or "where do I find it" must never be stored as the retailer or date.
  if (defersAnswer(answer) || QUESTION_START.test(answer) || asksWhereToFind(answer)) return;
  // A hedged answer is still the customer's best information; the reviewer sees that it is uncertain.
  const unsure = HEDGE.test(answer) ? ' (customer is not certain)' : '';
  let value = answer;
  if (field === 'retailer') value = answer.match(KNOWN_RETAILER)?.[1] || answer.replace(RETAILER_PREFIX, '').replace(/[.!]+$/, '');
  const accepts = {
    retailer: value.length <= 60 && /\p{L}/u.test(value) && value.split(' ').length <= 6,
    purchaseDate: answer.length <= 60 && DATE_ANSWER.test(answer),
    issue: answer.length >= 8 && answer.split(' ').length >= 2,
    model: /^[a-z0-9][a-z0-9 ._/-]{2,30}$/i.test(answer) && /\d/.test(answer)
  };
  if (accepts[field]) {
    state.details[field] = { value: `${field === 'retailer' ? value : answer}${field === 'model' ? '' : unsure}`, evidence: answer, source: 'text', messageId: '' };
  }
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
    // A hedged customer answer ("I think it was Amazon") is still their best information; the reviewer sees it is uncertain.
    const hedged = fact?.confidence === 'medium' && fact.source === 'text' && HEDGED_FIELDS.includes(fact.field) &&
      HEDGE.test(String(text)) && !state.details[fact.field];
    if (!FIELDS.includes(fact?.field) || !clean(fact.value) || !clean(fact.evidence) || (fact.confidence !== 'high' && !hedged)) continue;
    if (fact.source === 'text' && (!quotedCustomerText.includes(clean(fact.evidence).toLowerCase()) ||
      !clean(fact.evidence).toLowerCase().includes(clean(fact.value).toLowerCase()))) continue;
    if (fact.source === 'image' && !files.some(file => !file.failure && file.index === fact.uploadIndex)) continue;
    if (!['text', 'image'].includes(fact.source)) continue;
    const old = state.details[fact.field];
    const next = { value: hedged ? `${clean(fact.value, 560)} (customer is not certain)` : clean(fact.value), evidence: clean(fact.evidence), source: fact.source, messageId };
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
    if (REQUIRED.includes(item.field) && clean(item.evidence) && String(text).toLowerCase().includes(clean(item.evidence).toLowerCase()) &&
      !state.details[item.field] && LACK_WORDING.test(String(text).replace(/[’‘]/g, "'")) &&
      (item.field === state.lastAsked || UNAVAILABLE_TOPIC[item.field].test(String(text)))) {
      state.unavailable.push(item.field);
    }
  }
  if (!['information', 'new_topic', 'cancel'].includes(extraction.intent) && !files.length) {
    // Only facts actually recorded above count; a hedged, low-confidence extraction ("I think Amazon")
    // must not block recording the customer's direct answer.
    const factsFromMessage = new Set(Object.entries(state.details).filter(([, fact]) => fact.messageId === messageId).map(([field]) => field));
    applyDirectAnswer(state, text, factsFromMessage);
    if (state.details[state.lastAsked] && !state.details[state.lastAsked].messageId) state.details[state.lastAsked].messageId = messageId;
  }
  return normalizeWarranty(state);
}

const IMPATIENT =
  /!{2,}|\basap\b|\burgent(?:ly)?\b|\bimmediately\b|\bright now\b|\bstop asking\b|\bhow many times\b|\balready (?:told|gave|said|sent|answered)\b|\buse (?:the )?(?:information|info|details) (?:that )?i (?:have )?(?:given|gave|provided)\b|\bjust (?:send|replace|give)\b/i;

/** The customer is pushing to move on rather than answering the next intake question. */
export function wantsToMoveOn(text) {
  const value = String(text || '').replace(/[’‘]/g, "'");
  return IMPATIENT.test(value) || (PREFERS_EMAIL.test(value) && !NO_EMAIL.test(value));
}

/** Compare what was collected, not when or how it was quoted: a re-read of the same model is not new evidence. */
export function warrantyEvidenceKey(input) {
  const state = normalizeWarranty(input);
  const details = Object.keys(state.details).sort().map(field => [field, comparableValue(field, state.details[field].value)]);
  return JSON.stringify([details, [...state.unavailable].sort(), [...state.skipped].sort(), state.conflicts,
    state.uploads.map(file => [file.messageId, file.uploadIndex, file.name, file.kind, file.readable])]);
}

/** Tell the customer where the pending detail is usually found, without counting it as another ask. */
export function warrantyFindHelp(input) {
  const state = normalizeWarranty(input);
  const field = state.lastAsked;
  const amazon = /amazon/i.test(state.details.retailer?.value || '');
  const orders = amazon ? 'in your Amazon account under Your Orders' : "in the order history of the retailer's website or app";
  const help = {
    receipt: `Proof of purchase is usually your store receipt, the order confirmation email, or the order page ${orders}. A clear screenshot or photo of it works.`,
    purchaseDate: `The purchase date is on your receipt or order confirmation email, or ${orders}. An approximate date is fine; just say it is approximate.`,
    retailer: 'The retailer is the store or website where you bought the product. It is shown on your receipt, order confirmation email or card statement.',
    model: "The model number is on the product's rating label, usually on the back or bottom of the unit, and often on the box. A clear photo of the whole label also works.",
    issue: 'Just describe what the product does or does not do, and anything you have already tried.'
  }[field];
  if (!help) return '';
  return `${help}\n\nSend it here when you have it. If you cannot find it, just tell me and I will continue without it.`;
}

/** Acknowledge "let me check" without moving on to another question. */
export function warrantyWaitReply(input) {
  const state = normalizeWarranty(input);
  const what = { receipt: 'upload the receipt or order confirmation here', purchaseDate: 'send the purchase date here',
    retailer: 'tell me where you bought it', model: 'send the model number or a photo of the label here',
    issue: 'describe the problem here' }[state.lastAsked] || 'send it here';
  return `Sure, take your time. When you have it, ${what}. If you cannot find it, just tell me and I will continue without it.`;
}

/**
 * Stop asking: hand the case to a human with what was collected. Missing details are
 * recorded as not provided yet (not as "cannot supply") so the reviewer can still ask.
 */
export function finishIntakeNow(input) {
  const state = normalizeWarranty(input);
  const hasReceipt = state.uploads.some(file => file.kind === 'receipt' && file.readable);
  const missing = { model: !state.details.model, issue: !state.details.issue, receipt: !hasReceipt,
    purchaseDate: !state.details.purchaseDate, retailer: !state.details.retailer };
  state.skipped = REQUIRED.filter(field => missing[field] && !state.unavailable.includes(field));
  state.conflicts = [];
  return state;
}

export function warrantySummary(state) {
  const labels = { model: 'Model', manufacturerBrand: 'Product brand', productDescription: 'Product', serialNumber: 'Serial/date code', manufactureDate: 'Manufacture date (not purchase date)',
    purchaseDate: 'Reported purchase date', retailer: 'Retailer', orderNumber: 'Order reference', issue: 'Reported issue', country: 'Country', priorClaimReference: 'Existing claim reference' };
  const lines = Object.entries(state.details).map(([key, fact]) => `- ${labels[key]}: ${display(fact.value)}`);
  const receipts = state.uploads.filter(file => file.kind === 'receipt' && file.readable);
  lines.push(`- Proof of purchase: ${receipts.length ? 'received for human verification' : state.unavailable.includes('receipt') ? 'customer cannot supply it; human review needed'
    : state.skipped.includes('receipt') ? 'not provided in this chat yet' : 'not yet readable/received'}`);
  for (const field of state.unavailable.filter(field => field !== 'receipt')) lines.push(`- ${labels[field] || field}: customer cannot supply it`);
  for (const field of state.skipped.filter(field => field !== 'receipt' && !state.unavailable.includes(field) && !state.details[field])) {
    lines.push(`- ${labels[field] || field}: not provided in this chat yet`);
  }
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
    if (!missing[field] || state.unavailable.includes(field) || state.skipped.includes(field)) continue;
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
