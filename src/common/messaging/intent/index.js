// These recognize request forms, not product-name aliases or business facts.
// Catalog filters still come only from the current brand's stored labels.
const PROCEDURAL_RECOMMENDATION =
  /\b(?:suggest|recommend)\b.{0,60}\b(?:how to|steps?|instructions?|procedures?|repair|cleaning methods?)\b/i;
const DIRECT_PRODUCT_RECOMMENDATION = /^(?:(?:please|kindly)\s+)?(?:suggest|recommend)\b/i;
const PRODUCT_SELECTION_LANGUAGE =
  /\b(?:suggest|recommend|recommendations?|help me (?:choose|pick|select)|looking for|which .{0,100}(?:buy|choose|pick)|best .{0,100}(?:options?|products?|models?))\b/i;
const PURCHASE_REQUEST =
  /^(?:(?:please|kindly)\s+)?(?:buy|purchase)\s+\S|\b(?:where|how)\s+(?:(?:can|could|do) (?:i|we)|to)\s+(?:buy|purchase|order)\b|\b(?:can (?:i|we)|(?:i|we) (?:want|need) to)\s+(?:buy|purchase)\b|\b(?:purchase link|buying link|link to (?:buy|purchase)|in stock|out of stock|how much does .{1,80} cost)\b|\b(?:kaha+n?|kidhar)\s+(?:se\s+)?(?:buy|purchase|kharid\w*|mile\w*)\b|कहाँ से खरीद|कहां से खरीद/u;
const HUMAN_SUPPORT_LANGUAGE =
  /\b(?:agents?|human|person|staff|specialist|representatives?|reps?|manager|supervisor|tickets?|complaints?|claims?|escalat\w*|speak|talk|support team|customer service|someone|somebody|call(?:\s*back)?|callback|phone|live chat)\b/i;
const DIRECT_INFORMATION_REQUEST = /^(?:(?:please|kindly)\s+)?(?:find|compare|show|list|describe|explain|tell me about|give me)\b/i;
const SIMPLE_GREETING = /^(?:hi|hello|hey|thanks|thank you|good (?:morning|afternoon|evening))[!.?\s]*$/i;
const HOURS_REQUEST_START = /^(?:what(?:'?s| are| is)|(?:can|could|would) you (?:please )?(?:tell me|share|give me)|tell me(?: about)?|give me|show me|share|i (?:need|want)(?: to know)?|(?:may|can) i (?:know|get))\s+/i;
// "you" covers the common "what is you operating hours" typo.
const SUPPORT_HOURS = /^(?:(?:your|you|ur|the|aapke?|aapki) )?(?:(?:customer (?:support|service|care)|(?:live )?(?:agents?|support)(?: team)?|office|business|work(?:ing)?|opening|closing|operating) )?(?:(?:business|office|working) )?(?:hours?|huors?|timings?)(?: of operation)?$/i;
const SUPPORT_OPENING_TIMES = /^(?:when|what time) (?:are you open|do you (?:open|close|work)|(?:is|does) (?:your )?(?:support(?: team)?|customer (?:service|support)) (?:open|close|operate|available)|(?:can|may) i (?:reach|call|contact) (?:you|(?:your )?(?:support(?: team)?|customer (?:service|support))))$/i;
const SUPPORT_OPEN_STATUS =
  /^(?:(?:are|r) (?:you|u|you guys)|(?:are|is) your (?:office|team|support(?: team)?|customer (?:service|support))) (?:open|closed)$/i;
// "...hours today", "are you open on Sunday" and "...on weekends" still ask for the weekly schedule.
const HOURS_DAY_QUALIFIER =
  /\s+(?:(?:on|for|this|next|during the|over the) )?(?:today|tonight|tomorrow|now|right now|weekends?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)$/i;

/** Recognize standalone questions about the support team's recurring schedule. */
export function isSupportHoursQuestion(value) {
  // Strip trailing punctuation together with any space before it ("hours ?").
  const question = String(value || '').normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ').trim().replace(/[\s?.!,]+$/, '')
    .replace(/^(?:(?:hi|hello|hey)(?: there)?[,!.\s]+)?(?:(?:please|kindly)\s+)?/, '')
    .replace(/(?:,?\s+please|\s+kya (?:hai|hain|h)|\s+bata (?:do|dijiye)|[,.!?]*\s+(?:thanks|thank you|thx))$/, '')
    .replace(/[\s?.!,]+$/, '');
  const core = question.replace(HOURS_DAY_QUALIFIER, '');
  return SUPPORT_HOURS.test(core.replace(HOURS_REQUEST_START, '')) ||
    SUPPORT_OPENING_TIMES.test(core) ||
    SUPPORT_OPEN_STATUS.test(core) ||
    /^(?:(?:आपके|आपकी) )?(?:ऑफिस|कार्यालय|सपोर्ट|ग्राहक सेवा) (?:के |का )?(?:समय|घंटे)(?: क्या (?:है|हैं))?$/u.test(question.replace(/।$/, ''));
}

/**
 * Recognize a clear product-selection request from the existing question patterns.
 * @param {*} value - Input value being inspected or normalized.
 * @returns {boolean} Whether the message asks for product selection.
 */
export function isProductSelectionRequest(value) {
  const text = String(value || '').trim();
  if (PROCEDURAL_RECOMMENDATION.test(text)) {
    return false;
  }

  return DIRECT_PRODUCT_RECOMMENDATION.test(text) || PRODUCT_SELECTION_LANGUAGE.test(text);
}

export function isProductPurchaseRequest(value) {
  return PURCHASE_REQUEST.test(String(value || '').trim().toLowerCase());
}

export function mightRequestHumanSupport(value) {
  return HUMAN_SUPPORT_LANGUAGE.test(String(value || ''));
}

/**
 * Recognize an informational question that does not need the escalation classifier.
 * @param {*} value - Input value being inspected or normalized.
 * @returns {boolean} Whether the existing informational shortcut applies.
 */
export function isClearInformationRequest(value) {
  const text = String(value || '').trim();
  if (!text || mightRequestHumanSupport(text)) {
    return false;
  }

  return isProductSelectionRequest(text) || DIRECT_INFORMATION_REQUEST.test(text) || SIMPLE_GREETING.test(text);
}
