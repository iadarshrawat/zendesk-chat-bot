const ACCEPTANCE =
  /^(?:(?:yes|yeah|yep|sure|okay|ok|haan|han|ha|ji|bilkul|हाँ|हां|जी)(?:[,\s]+(?:please|thanks|thank you|go ahead|connect me(?:\s+(?:to|with)\s+(?:(?:an?|the|your)\s+)?(?:agent|human|representative|support team))?)){0,2}|please do|go ahead)[.!\s]*$/i;
const CONNECTION_RECIPIENT = '(?:(?:an?|the|your)\\s+)?(?:human\\s+)?(?:agent|representative|support team|human)';
const CONNECTION_REQUEST = new RegExp(
  `^(?:(?:yes|yeah|sure)[,\\s]+)?(?:(?:please|kindly)\\s+)?(?:` +
    `(?:(?:can|could|would) you (?:please )?)?(?:connect|transfer) me (?:to|with) ${CONNECTION_RECIPIENT}|` +
    `(?:i want|i would like|i'd like) to (?:speak|talk|connect) (?:to|with) ${CONNECTION_RECIPIENT}` +
  `)(?:[,\\s]+please)?[.!?\\s]*$`, 'i'
);
const CANCELLATION =
  /^(?:no(?: thanks| thank you)?|(?:no[,\s]+)?cancel(?: (?:it|the request|agent request|escalation|handoff))?|never mind|nevermind|not now|nahi|nahin|नहीं)[.!\s]*$/i;
const FORM_HELP =
  /(?:\b(?:form|button|link|option)\b.{0,70}\b(?:see|find|visible|show|open|again|where|missing|nahi|nahin)\b|\b(?:see|find|show|open|resend|where|missing)\b.{0,70}\b(?:form|button|link|option)\b)/i;
const PRODUCT_DOCUMENT_REFERENCE =
  /\b(?:manuals?|pdfs?|documentation|documents?|sds|safety data sheets?|downloads?|models?|items?|products?)\b|\b(?:[a-z][a-z0-9]*[-_]?\d[a-z0-9_-]*|\d{5,})\b/i;
const WAITING =
  /^(?:(?:i(?:'m| am)|we(?:'re| are))\s+)?(?:still\s+)?waiting[.!?\s]*$|\b(?:any (?:update|news)|anyone (?:there|working)|is (?:someone|anyone) (?:there|working)|where is (?:the|my) agent|request status|connect hua|abhi tak)\b/i;
const AGENT_RECIPIENT = /\b(?:agents?|humans?|representatives?|support team)\b/i;
const OFFER_QUESTION_START = /\b(?:would you like|would you prefer|shall i|do you want|want me to|should i|can i|may i|kya (?:aap|main))\b/i;
const OFFER_CONNECTION_ACTION = /\b(?:connect|speak|talk|reach|ask|request|put you in touch|baat)\b/i;
const DIRECT_AGENT_CHOICE = /^(?:\s+(?:an?|the|our|your|human))?\s+(?:agents?|humans?|representatives?|support team)\b/i;
const DECLARATIVE_AGENT_OFFER = /\b(?:i|we)\s+can\s+(?:also\s+)?(?:help\s+(?:you\s+)?(?:to\s+)?)?(connect|put you in touch|request)\b/i;
const CONDITIONAL_AGENT_CHOICE = /\b(?:if you(?:['’]d| would) like|let (?:me|us) know (?:if|whether) you(?:['’]d| would) like)\b/i;
const REPORTED_OFFER = /\b(?:for example|example(?=:)|hypothetical|imagine|suppose|sample wording|quoted?|(?:manual|article|document|website|customer|user|assistant|bot|they|you)\s+(?:says?|said|states?|wrote|asked)|if (?:i|we|someone) (?:say|said))\b/i;
const NEGATED_OFFER_PREFIX = /\b(?:not|never|cannot|can['’]t|don['’]t|won['’]t|unable|false)\b/i;
const OFFER_CONTINUATION = /^(?:let (?:me|us) know (?:if|whether|how)\b.{0,90}\b(?:like|prefer|proceed|continue)\b|would you like to (?:continue|proceed)\b|(?:i['’]ll|i will|we['’]ll|we will) ask\b)/i;
const OPTIONAL_CUSTOMER_MENU = /^(?:if you(?:['’]d| would) like|let (?:me|us) know|feel free|would you like|would you prefer|do you (?:want|need)|what would be most helpful|how (?:can|may) i help)\b/i;
const REQUIRED_DETAIL_REQUEST = /^(?:(?:please|kindly)\s+)?(?:provide|share|tell me|confirm|specify|describe)\b.{0,200}\b(?:model|serial|purchase|bought|receipt|retailer|seller|date|when|whether|what happened|symptoms?|error|issue|condition|missing|lost)\b/i;
const SUPPORT_CONTACT_TARGET =
  /\b(?:support|customer (?:service|care)|service (?:team|desk|department)|manufacturer|representative)\b|सपोर्ट|ग्राहक सेवा/i;
const DIRECT_CONTACT_ACTION =
  /\b(?:call|reach|speak|talk|submit|raise)\b|\b(?:contact|phone)\s+(?!(?:details?|information|numbers?|phone|telephone)\b)\S+|संपर्क|कॉल/i;
const PORTAL_ACTION = /\b(?:visit|open|use|go to|head to)\b|खोल|जाएं/i;
const SUPPORT_CONTACT_CHANNEL =
  /\b(?:support|service|customer)\s+portal\b|\b(?:help\s*desk|phone|telephone|hotline|helpline|call|number)\b|\+?\d[\d ().-]{6,}\d|पोर्टल|फ़ोन|फोन|नंबर/i;
const DOCUMENT_SELF_SERVICE = /\b(?:download|read|view|find|access)\b.{0,70}\b(?:manual|sds|safety data sheet|specification sheet|guide|article)\b/i;
const NEGATED_CONTACT = /\b(?:do not|don't|should not|shouldn't|cannot|can't|no need to|need not|avoid)\b.{0,60}\b(?:contact|call|phone|visit|use|open|reach|submit)\b|(?:संपर्क|कॉल).{0,25}(?:न करें|मत करें)/i;
const EMERGENCY_CONTACT = /\b(?:emergency services?|poison (?:control|cent(?:er|re))|ambulance|fire department|police)\b|आपातकालीन|ज़हर नियंत्रण/i;
const OWN_SUPPORT_NAME = /\bmr[.\s_-]*brands?\b/i;
const OWN_SUPPORT_WORDING = /\bour\s+(?:support|customer (?:service|care)|team|website|(?:request|contact|support|service) form|(?:support|service) portal)\b|\b(?:contact|reach|call|message)\s+us\b/i;
const SUPPORT_FORM = /\b(?:(?:request|contact|support|service|agent|warranty|claim)\s+)?forms?\b/i;
const FORM_ACCESS_REQUEST = /\b(?:where|find|locate|see|show|send|open|access|get|link|missing|visible)\b|\b(?:did not|didn't|cannot|can't)\b|नहीं मिल|कहाँ|कहां|nahi|nahin|kahan/i;
const PRODUCT_DOCUMENT = /\b(?:manuals?|pdfs?|sds|msds|safety data sheets?|specification sheets?|documentation|user guides?)\b/i;
const OTHER_FORM_OWNER = /\b(?:retailer|seller|marketplace|amazon|ebay|walmart|google|tax|bank|school|employer|insurance|manufacturer)\b/i;
const FORM_DIRECTION = /\b(?:forms?|website|(?:support|service|contact) portal|requests?\s+(?:page|section))\b|\bmrbrands?\.(?:com|net)\b/i;
const FORM_LOCATION = /\b(?:forms?|portals?)\b.{0,60}\b(?:available|found|located|on (?:our|the)|at https?:|at www\.)/i;
const SUPPORT_PURPOSE = /\b(?:support|request|contact|service|assistance|help|replacement|forms?)\b/i;
const SUBMISSION_INTAKE = /\b(?:proof of purchase|receipts?|details)\b.{0,100}\b(?:when (?:you )?submitt?\w*|to submit|for (?:the |your )?form)\b/i;
const FORM_ACCESS_NEGATED = /\b(?:do not|don't|no need to|never)\b.{0,50}\b(?:send|show|find|get|open|submit|fill)\b|\bnot (?:asking|looking) for\b/i;
const PROVENANCE_QUESTION = /\b(?:source|provenance|where.{0,65}(?:data|information)|how.{0,30}know)\b/i;
const OWN_CHAT_SUPPORT_OFFER = /\b(?:connect|help request)\b[\s\S]{0,140}\b(?:our support team|agent follow-up)\b[\s\S]{0,60}\bhere\b/i;
const SUPPORT_CASE = String.raw`(?:(?:agent|human|warranty|support|replacement|repair|refund|review|service|follow[- ]up)\s+){0,3}(?:claims?|requests?|tickets?|cases?|forms?|escalations?|conversation|chat)`;
const SUPPORT_RECORD = String.raw`(?:${SUPPORT_CASE}|(?:warranty |purchase )?(?:details|documents?|receipts?)|(?:human |warranty )?review)`;
const HANDOFF_RESULT = String.raw`(?:submitted|filed|escalated|transferred|connected|forwarded|sent|routed|assigned|queued|created|opened|raised|logged|completed|approved|denied|accepted|processed|requested|handed over)`;
const REVIEW_PROGRESS = String.raw`(?:under review|pending review|in (?:the )?(?:agent |support |review )?queue|being reviewed|with (?:our |the )?(?:support team|review team|agent))`;
const TRANSFER_QUESTIONS = [
  new RegExp(String.raw`^(?:has|have|was|were|is|are)\s+(?:my|the|this|our)\s+${SUPPORT_CASE}\s+(?:(?:still|already)\s+)?(?:been\s+)?(?:${HANDOFF_RESULT}|${REVIEW_PROGRESS})\b`, 'i'),
  new RegExp(String.raw`^(?:did|have)\s+(?:you|your team)\s+(?:already\s+)?(?:submit|file|escalate|transfer|forward|send|review|approve|deny|${HANDOFF_RESULT})\b[^.!?]{0,100}\b${SUPPORT_CASE}\b`, 'i'),
  new RegExp(String.raw`^(?:what(?:'s| is)\s+the\s+)?status\s+(?:of|on|for)\s+(?:my|the|this)\s+${SUPPORT_CASE}\b`, 'i'),
  /\b(?:mera|meri|hamara|humara)\b.{0,55}\b(?:claim|request|ticket|case)\b.{0,45}\b(?:submit|file|escalate|transfer|forward|approve|review)\w*\b.{0,24}\b(?:hua|hui|huyi|gaya|gayi|kiya|ki)\b/i,
  /(?:मेरा|मेरी|क्या).{0,65}(?:दावा|क्लेम|अनुरोध|टिकट|रिक्वेस्ट).{0,60}(?:जमा|भेज|एस्केलेट|ट्रांसफर|सबमिट|समीक्षा|मंजूर|स्वीकृत)/u
];
const UNSUPPORTED_CLAIMS = [
  new RegExp(String.raw`\b(?:i(?:'ve| have| am|'m)?|we(?:'ve| have| are|'re)?)\s+(?:(?:already|now|successfully|just)\s+){0,2}(?:${HANDOFF_RESULT}|connecting|transferring|escalating|submitting|forwarding|sending|notified)\b[^.!?]{0,100}\b(?:${SUPPORT_RECORD}|agent|support|team)\b`, 'i'),
  new RegExp(String.raw`\b(?:your|the|this|a)\s+${SUPPORT_RECORD}\s+(?:(?:has|have)\s+(?:already\s+)?been\s+|(?:is|are|was|were)\s+)?(?:(?:already|successfully|now)\s+){0,2}(?:${HANDOFF_RESULT}|${REVIEW_PROGRESS})\b`, 'i'),
  new RegExp(String.raw`^${SUPPORT_CASE}(?:(?:\s+status)?\s*:\s*|\s+)(?:${HANDOFF_RESULT}|${REVIEW_PROGRESS})\b`, 'i'),
  new RegExp(String.raw`\b(?:our|the)\s+(?:support|review|warranty)\s+team\s+(?:has|have|is|are)\s+(?:already\s+|now\s+)?(?:received|reviewing|working on)\b[^.!?]{0,90}\b${SUPPORT_RECORD}\b`, 'i'),
  /\byou(?:'re| are| have been)\s+(?:now\s+)?(?:connected|transferred|queued)\b/i,
  /\b(?:thank you|thanks)\s+for\s+(?:filling|submitting|completing)\b/i,
  /\b(?:agent|team|representative)\b.{0,50}\b(?:will (?:join|contact|call|be with)|has joined|is connected|shortly)\b/i,
  /\byou(?:'ll| will)\s+(?:hear|receive|get)\b[^.!?]{0,60}\b(?:from (?:our |the )?(?:support team|review team|agent)|(?:an? )?(?:call|email) within)\b/i,
  /\b(?:aapka|aapki|aapke|maine|humne)\b.{0,100}\b(?:submit|file|escalate|transfer|connect|forward|create|approve|review)\w*\b.{0,42}\b(?:diya|di|gaya|gayi|ho gaya|ho gayi|kar raha|kar diya)\b/i,
  /(?:आपका|आपकी|आपके|मैंने|हमने).{0,100}(?:जमा|भेज|एस्केलेट|ट्रांसफर|सबमिट|फ़ॉरवर्ड|समीक्षा|मंजूर|स्वीकृत).{0,45}(?:दिया|दिया गया|कर दी|हो गया|हो गई|किया गया|में है)/u
];

function handoffText(text) {
  return String(text || '').normalize('NFKC').replace(/[‘’]/g, "'")
    .replace(/<[^>]*>/g, ' ').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^[-•]\s+/, '');
}

export function acceptsAgentOffer(text) {
  return ACCEPTANCE.test(String(text || '').trim());
}

// While our invitation is the latest question, customers answer it in their own
// words ("Yes please god bless", "yes, I would like a human agent"). Anything
// hedged, negated or asking a new question still goes to the normal pipeline.
const PENDING_AFFIRMATIVE = /^(?:yes|yess+|yeah|yea|yep|yup|ya|sure|ok(?:ay)?|absolutely|definitely|of course|go ahead|please (?:do|connect|go ahead|yes)|haan|han|ha|ji|bilkul|हाँ|हां|जी)\b/i;
const PENDING_HEDGE =
  /[?？]|\b(?:no|not|don't|do not|never|cancel|wait|but|however|instead|first|before|later|maybe|nahi|nahin|what|how|why|where|which|when|can you|could you)\b/i;

// Bare requests such as "Agent", "real person please" or "I need a human".
const DIRECT_HUMAN_REQUEST =
  /^(?:(?:hi|hello|hey)[,!\s]+)?(?:(?:i (?:want|need)(?: to (?:speak|talk) (?:to|with))?|give me|get me|let me (?:speak|talk) (?:to|with)|(?:can|could|may) i (?:get|have|speak to|talk to|speak with|talk with)|please)\s+)?(?:(?:an?|the|a real|real|live|human|actual)\s+){0,2}(?:agents?|humans?|person|representatives?|reps?|operator|customer service|support team|someone real)(?:\s+please)?[.!\s]*$/i;

/** A short, unambiguous request for a person; the LLM classifier handles everything else. */
export function requestsHumanDirectly(text) {
  const value = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  return value.length <= 80 && (DIRECT_HUMAN_REQUEST.test(value) || acceptsAgentConnectionRequest(value));
}

/** Accept a plain-language "yes" to the invitation that is currently pending. */
export function acceptsPendingAgentOffer(text) {
  const value = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (!value || value.length > 140) return false;
  if (acceptsAgentOffer(value) || acceptsAgentConnectionRequest(value)) return true;
  return PENDING_AFFIRMATIVE.test(value) && !PENDING_HEDGE.test(value);
}

/** A clear response to an existing invitation must work even if the model is unavailable. */
export function acceptsAgentConnectionRequest(text) {
  return CONNECTION_REQUEST.test(String(text || '').trim().replace(/[’‘]/g, "'"));
}

export function cancelsAgentRequest(text, payload) {
  return (
    CANCELLATION.test(String(text || '').trim()) ||
    [text, payload].some(value => ['CANCEL_ESCALATION', '_NO_CANCEL', '❌ No, Cancel'].includes(value))
  );
}

export function needsFormHelp(text) {
  const message = String(text || '');
  // A product/download link is a knowledge request, even during an unfinished
  // handoff. Reopening intake here would discard the customer's actual request.
  return FORM_HELP.test(message) && !PRODUCT_DOCUMENT_REFERENCE.test(message);
}

export function asksTransferConfirmation(text) {
  const question = handoffText(text);
  return !/[?!]\s+\p{L}/u.test(question) && TRANSFER_QUESTIONS.some(pattern => pattern.test(question));
}

// "Will I hear back from them?", "when will an agent reply?", "will someone contact me?"
const HEAR_BACK =
  /\b(?:will|when will|how (?:long|soon)(?: until| before| will)?|is)\b[^.?!]{0,40}\b(?:hear back|get (?:a |any )?(?:reply|response|call|email)|(?:someone|somebody|anyone|an? agent|the agent|they|them|support|your team)\s+(?:contacts?|calls?|emails?|reach(?:es)?|repl(?:y|ies)|responds?|gets? back)|be contacted)\b/i;

export function asksHandoffStatus(text) {
  const value = String(text || '');
  return WAITING.test(value) || HEAR_BACK.test(value) || asksTransferConfirmation(text);
}

// Owning or using an address, not receiving a message: "I did not get an email" is not this.
const NO_EMAIL =
  /\b(?:no|have no|don'?t have|do not have|doesn'?t have|does not have|haven'?t got|not have|without|can'?t use|cannot use|don'?t use|do not use)(?:\s+(?:an?|any|my|the))?\s+e-?mail(?:\s+(?:address|account|id))?\b|\be-?mail\b[^.?!]{0,25}\b(?:doesn'?t|does not|isn'?t|is not)\s+work/i;

/** The customer cannot complete an email-based form ("I do not have email", "no email address"). */
export function lacksEmail(text) {
  return NO_EMAIL.test(String(text || '').replace(/[’‘]/g, "'"));
}

// "That would be ok", "sounds good", "ok thanks" while our form is open: agreement, not a new question.
const FORM_ACKNOWLEDGEMENT =
  /^(?:(?:that|it|this)(?:'s| is| would be| will be| sounds| seems)\s+|sounds\s+|(?:i|we) will\s+|will\s+)?(?:ok(?:ay)?|fine|good|great|perfect|alright|all right|sure|yes|yeah|yep|cool|thanks?|thank you|got it|do|do it|understood|noted)\b(?:[\s,.!]+(?:thanks?|thank you|please|i will|will do|ok(?:ay)?|great|then))*[\s.!]*$/i;
// "What info do you need?", "what should I put in the form?"
const FORM_FIELDS_QUESTION =
  /^(?:(?:so|ok(?:ay)?|and)[,\s]+)?(?:what|which)\s+(?:(?:info(?:rmation)?|details?|data|fields?)\s+(?:do|does|would|will|should|did)\s+(?:you|i|they|the form)\b|(?:else\s+)?(?:do|does|would|will)\s+(?:you|they|the form)\s+need\b|should i\s+(?:put|enter|write|fill|include|send|give|provide)\b)/i;

/** A short "ok" to the open form; it still has to be submitted. */
export function acknowledgesForm(text) {
  const value = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  return value.length <= 60 && FORM_ACKNOWLEDGEMENT.test(value);
}

/** The customer asks what the open form needs. */
export function asksFormFields(text) {
  const value = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  return value.length <= 120 && FORM_FIELDS_QUESTION.test(value);
}

const PHONE_CONTACT =
  /\b(?:via|by|over the|on the|through)\s+(?:tele)?phone\b|\bphone\s+(?:call|me|support|rep|agent)\b|\bcall\s+(?:me|us|back)\b|\bcall\s*back\b|\bcallback\b|\b(?:talk|speak)\b[^.?!]{0,40}\b(?:phone|call)\b|\b(?:phone|contact|support)\s+number\b/i;

/** The customer wants to be reached by phone, or asks for a phone number to call. */
export function wantsPhoneContact(text) {
  return PHONE_CONTACT.test(String(text || ''));
}

export function confirmsAgentRequest(text, payload) {
  return [text, payload].some(value =>
    [
      'ESCALATE_TO_AGENT',
      '_YES_CONNECT_ME_TO_AGENT',
      '_YES_REQUEST_AGENT_FOLLOW_UP',
      '✅ Yes, Connect me to Agent',
      '✅ Yes, Request agent follow-up',
      'CONNECT_TO_AGENT'
    ].includes(value)
  );
}

/**
 * Reject generated operational confirmations; only backend templates may announce handoff actions.
 * @param {string} text - Untrusted model reply.
 * @returns {boolean} Whether the reply contains a known unsupported handoff claim.
 */
export function hasUnsupportedHandoffClaim(text) {
  const matches = value => UNSUPPORTED_CLAIMS.some(pattern => pattern.test(handoffText(value)));
  return matches(text) || replyClauses(text).some(matches);
}

/** Keep guidance before a false confirmation. Later wording may assume the action happened. */
export function withoutUnsupportedHandoffClaims(text) {
  const clauses = replyClauses(text);
  const firstClaim = clauses.findIndex(hasUnsupportedHandoffClaim);
  if (firstClaim === -1) return ''; // The claim spans multiple clauses.
  const guidance = clauses.slice(0, firstClaim).join('\n\n').trim();
  return hasUnsupportedHandoffClaim(guidance) ? '' : guidance;
}

/**
 * Detect a requested backend agent offer, including older model replies without the control field.
 * @param {Object} answer - Validated model answer and optional offerAgent boolean.
 * @returns {boolean} Whether the backend should render its own agent offer.
 */
export function requestsAgentOffer(answer, supportNames = []) {
  if (answer?.backendWorkflow === 'product_scope') return false;
  return answer?.offerAgent === true || hasAgentOfferQuestion(answer?.reply) ||
    recommendsSupportContact(answer?.reply) || recommendsOwnSupportContact(answer?.reply, supportNames);
}

export function hasAgentOfferQuestion(text) {
  return generatedAgentOfferSpans(String(text || '')).length > 0;
}

function maskQuotedOffers(text) {
  // Quoted examples and code are reference data, not an offer from this bot.
  // Preserve offsets and newlines so the same spans can clean the original text.
  return text.replace(/```[\s\S]*?```|`[^`\n]*`|^\s*>[^\n]*|"[^"\n]*"|“[^”\n]*”|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gmu,
    quoted => quoted.replace(/[^\n]/g, ' '));
}

function offerSentenceSpans(text) {
  const spans = [];
  let start = 0;
  for (const boundary of text.matchAll(/(?<!\bMr\.)(?<=[.!?？])\s+|\n+/gi)) {
    spans.push({ start, end: boundary.index, text: text.slice(start, boundary.index) });
    start = boundary.index + boundary[0].length;
  }
  if (start < text.length) spans.push({ start, end: text.length, text: text.slice(start) });
  return spans;
}

function sentenceOffersAgent(sentence) {
  if (REPORTED_OFFER.test(sentence)) return false;
  const question = OFFER_QUESTION_START.exec(sentence);
  if (question) {
    const body = sentence.slice(question.index + question[0].length);
    if (!NEGATED_OFFER_PREFIX.test(body) && AGENT_RECIPIENT.test(body) &&
      (OFFER_CONNECTION_ACTION.test(body) || DIRECT_AGENT_CHOICE.test(body))) return true;
  }
  const declarative = DECLARATIVE_AGENT_OFFER.exec(sentence);
  if (declarative) {
    // A negative/reporting prefix must not turn "I don't think we can ..."
    // into an offer. A later explicit "but I can ..." starts a new clause.
    // "…can't fix this — in that case I can connect you" starts a new clause at the dash.
    const prefix = sentence.slice(0, declarative.index).split(/\b(?:but|however|instead)\b|;|\s[—–-]\s|[—–]/i).at(-1);
    const recipient = sentence.slice(declarative.index + declarative[0].length, declarative.index + declarative[0].length + 140);
    const asksForAgent = declarative[1].toLowerCase() !== 'request' || DIRECT_AGENT_CHOICE.test(recipient);
    if (!NEGATED_OFFER_PREFIX.test(prefix) && asksForAgent && AGENT_RECIPIENT.test(recipient)) return true;
  }
  const conditional = CONDITIONAL_AGENT_CHOICE.exec(sentence);
  return Boolean(conditional && DIRECT_AGENT_CHOICE.test(sentence.slice(conditional.index + conditional[0].length)));
}

function generatedAgentOfferSpans(text) {
  const sentences = offerSentenceSpans(maskQuotedOffers(text));
  const offers = [];
  for (let index = 0; index < sentences.length; index += 1) {
    // Abbreviated example markers can form their own sentence before the text
    // being illustrated. They still do not authorize an actual bot offer.
    if (index > 0 && /^(?:e\.g\.|for example[.:]?|example:)$/i.test(sentences[index - 1].text.trim())) continue;
    if (!sentenceOffersAgent(sentences[index].text)) continue;
    const sentence = sentences[index].text;
    const starts = [OFFER_QUESTION_START.exec(sentence), DECLARATIVE_AGENT_OFFER.exec(sentence), CONDITIONAL_AGENT_CHOICE.exec(sentence)]
      .filter(Boolean).map(match => match.index);
    const actionStart = Math.min(...starts);
    const prefix = sentence.slice(0, actionStart);
    // Keep a complete instruction before an offer clause. Conditional offer
    // introductions (including manufacturer coordination) remain part of the
    // removed offer, rather than being retained as an unsupported promise.
    const hasGuidancePrefix = actionStart > 0 && /(?:;|,?\s+(?:and|then|but))\s*$/i.test(prefix) &&
      !/^\s*(?:if you|should you|let (?:me|us) know|would you like)/i.test(prefix);
    const offer = { start: sentences[index].start + (hasGuidancePrefix ? actionStart : 0), end: sentences[index].end };
    // Remove the rest of the generated consent wording, including a promised
    // intake step. The backend renders its own verified flow after this point.
    while (index + 1 < sentences.length && OFFER_CONTINUATION.test(sentences[index + 1].text.trim())) {
      offer.end = sentences[++index].end;
    }
    offers.push(offer);
  }
  return offers;
}

/** Separate a real customer-detail request from generated agent-consent wording. */
export function agentOfferClarification(reply, pendingQuestion) {
  const original = String(reply || '').trim();
  if (!generatedAgentOfferSpans(original).length) return null;
  let cleaned = withoutTrailingAgentOffer(original);
  const supplied = typeof pendingQuestion === 'string' ? pendingQuestion.trim() : '';
  // Explicit, visible question metadata is stronger than trying to infer a
  // question from the whole reply. Never retain text removed with the offer.
  if (supplied && supplied !== original && cleaned.includes(supplied)) {
    return { reply: cleaned, pendingQuestion: supplied };
  }
  const sentences = offerSentenceSpans(cleaned).map(span => span.text.trim()).filter(Boolean);
  const useful = sentences.filter(sentence => !OPTIONAL_CUSTOMER_MENU.test(sentence));
  // Metadata that was the entire original reply often included an offer. Find
  // the actual remaining question, including a clear imperative detail request.
  const detail = useful.filter(sentence => /[?？]$/.test(sentence) || REQUIRED_DETAIL_REQUEST.test(sentence)).at(-1) || null;
  if (useful.length !== sentences.length) cleaned = useful.join('\n\n');
  return { reply: cleaned, pendingQuestion: detail };
}

/** A human-support phone/portal recommendation also offers this chat's support flow. */
export function recommendsSupportContact(text) {
  const reply = maskQuotedOffers(String(text || '').normalize('NFKC'));
  // Urgent external services must not be displaced by this business's intake.
  if (EMERGENCY_CONTACT.test(reply)) return false;
  return reply.split(/(?<=[.!?])\s+|\n+/).some(clause => {
    const onlyDocumentAccess = DOCUMENT_SELF_SERVICE.test(clause) && !DIRECT_CONTACT_ACTION.test(clause);
    return !REPORTED_OFFER.test(clause) && SUPPORT_CONTACT_TARGET.test(clause) &&
      (DIRECT_CONTACT_ACTION.test(clause) || PORTAL_ACTION.test(clause)) &&
      SUPPORT_CONTACT_CHANNEL.test(clause) && !NEGATED_CONTACT.test(clause) && !onlyDocumentAccess;
  });
}

function mentionsOwnSupport(text, supportNames) {
  const normalized = String(text || '').normalize('NFKC').toLowerCase();
  return OWN_SUPPORT_NAME.test(normalized) || supportNames.some(name => {
    const words = String(name || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu);
    if (!words?.length) return false;
    const escaped = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(normalized);
  });
}

function replyClauses(text) {
  // Keep the business name "Mr. Brands" intact when splitting sentences.
  return String(text || '').split(/(?<!\bMr\.)(?<=[.!?])\s+|\n+/i).filter(part => part.trim());
}

function ownSupportReferral(clause, supportNames) {
  clause = maskQuotedOffers(clause);
  return !REPORTED_OFFER.test(clause) && !EMERGENCY_CONTACT.test(clause) && !NEGATED_CONTACT.test(clause) &&
    (mentionsOwnSupport(clause, supportNames) || OWN_SUPPORT_WORDING.test(clause)) &&
    (DIRECT_CONTACT_ACTION.test(clause) || FORM_LOCATION.test(clause) ||
      (PORTAL_ACTION.test(clause) && FORM_DIRECTION.test(clause) && SUPPORT_PURPOSE.test(clause))) &&
    !(DOCUMENT_SELF_SERVICE.test(clause) && !DIRECT_CONTACT_ACTION.test(clause));
}

/** Referrals to this support business use its existing chat handoff, even without a phone/portal keyword. */
export function recommendsOwnSupportContact(text, supportNames = []) {
  return replyClauses(text).some(clause => ownSupportReferral(clause, supportNames));
}

/** Discard generated directions to our offsite intake while keeping useful product guidance. */
export function withoutOwnSupportFormDirections(text, supportNames = []) {
  const reply = String(text || '');
  const clauses = replyClauses(reply);
  const isOwnFormDirection = clause => ownSupportReferral(clause, supportNames) && FORM_DIRECTION.test(clause);
  if (!clauses.some(isOwnFormDirection)) return reply;
  return clauses.flatMap(clause => {
    if (SUBMISSION_INTAKE.test(clause)) return [];
    if (!isOwnFormDirection(clause)) return [clause];
    // Preserve an immediate action in "Unplug it, then contact us via the form".
    const referralStart = clause.search(/\s*,?\s+(?:and|then)\s+(?=(?:contact|reach|visit|open|use|submit)\b)/i);
    const prefix = referralStart > 0 ? clause.slice(0, referralStart).trim() : '';
    const prefixIsOwnRoute = (mentionsOwnSupport(prefix, supportNames) || OWN_SUPPORT_WORDING.test(prefix)) &&
      FORM_DIRECTION.test(prefix) && !DOCUMENT_SELF_SERVICE.test(prefix);
    return prefix && !prefixIsOwnRoute ? [`${prefix.replace(/[,.!?]+$/, '')}.`] : [];
  }).join('\n\n').trim();
}

/** Recover a request for our support form from recent assistant context; this requests an offer, never consent. */
export function asksForOwnSupportForm(question, { history = '', supportNames = [], hasActiveRequest = false } = {}) {
  const text = String(question || '');
  if (!isSupportFormAccessRequest(text)) return false;
  const namesOwnBusiness = mentionsOwnSupport(text, supportNames);
  if (!namesOwnBusiness && OTHER_FORM_OWNER.test(text)) return false;
  if (namesOwnBusiness || hasActiveRequest) return true;
  const assistantTurns = [...String(history).matchAll(/(?:^|\n)(?:Bot|Assistant):\s*([\s\S]*?)(?=\n(?:Bot|Assistant|User|Customer):|$)/gi)];
  // A short detour (for example, asking where an answer came from) must not
  // erase a recent form referral. Customer-quoted instructions are not referrals.
  for (const turn of assistantTurns.slice(-3).reverse()) {
    if (OWN_CHAT_SUPPORT_OFFER.test(turn[1])) return true;
    const referrals = replyClauses(turn[1]).filter(clause => FORM_DIRECTION.test(clause) &&
      (DIRECT_CONTACT_ACTION.test(clause) || PORTAL_ACTION.test(clause) || FORM_LOCATION.test(clause)));
    if (referrals.length) return referrals.some(clause => ownSupportReferral(clause, supportNames));
  }
  return false;
}

export function isSupportFormAccessRequest(text) {
  const question = String(text || '');
  return SUPPORT_FORM.test(question) && FORM_ACCESS_REQUEST.test(question) && !PRODUCT_DOCUMENT.test(question) &&
    !NEGATED_CONTACT.test(question) && !FORM_ACCESS_NEGATED.test(question) && !PROVENANCE_QUESTION.test(question);
}

/** Remove generated consent offers and continuations; retain grounded answer/contact details. */
export function withoutTrailingAgentOffer(text) {
  const reply = String(text || '');
  const offers = generatedAgentOfferSpans(reply);
  if (!offers.length) return reply.trim();
  let clean = '';
  let start = 0;
  for (const offer of offers) {
    clean += reply.slice(start, offer.start);
    start = offer.end;
  }
  return `${clean}${reply.slice(start)}`.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    .replace(/(?:;|,?\s+(?:and|then|but))\s*$/i, '.');
}
