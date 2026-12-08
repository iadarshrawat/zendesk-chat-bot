import { isProductPurchaseRequest } from '../intent/index.js';
import { findProductIdentifier, isIdentityOnly } from '../productReference/index.js';

const PARTS_REQUEST = /\b(?:parts?|spare|replacement (?:parts?|pieces?|elements?))\b/i;
// "I've done all the troubleshooting and it still doesn't work": more lookups will not help; a person should review it.
const TROUBLESHOOTING_DONE =
  /\b(?:tried|done|did|followed|gone through|went through)\b[^.?!]{0,25}\b(?:all|every|everything|each)\b[^.?!]{0,25}\b(?:trouble[\s-]?shoot\w*|steps?|suggestions?|things?|fix(?:es)?)\b|\b(?:tried|done|did) (?:everything|it all|all of (?:that|those|them|it))\b|\bnothing (?:works|worked|helped|helps|fixed it)\b/i;

function clean(value) {
  return String(value || '').replace(/[<>\[\]`*\r\n]/g, ' ').trim().slice(0, 200);
}

/**
 * Name the product the customer is asking about now: a model typed in this message wins
 * over an older description saved earlier in the chat ("ceramic plug in space heater").
 */
function currentProduct(question, state) {
  const typedModel = findProductIdentifier(question);
  if (typedModel && /\d/.test(typedModel)) return clean(typedModel).toUpperCase();
  return clean(state.productReference);
}

/**
 * Describe the actual missing capability without inventing facts or losing the known product.
 * timeout: the turn ran out of time; unavailable: a provider/storage failure (worth retrying);
 * otherwise the checked information simply did not support an answer (retrying will not help).
 */
export function contextualFallback(question = '', state = {}, { timeout = false, unavailable = false, supportGoal } = {}) {
  const product = currentProduct(question, state);
  const text = String(question);
  const when = timeout ? ' in time' : unavailable ? ' right now' : '';
  if (TROUBLESHOOTING_DONE.test(text) && state.warranty?.status !== 'collecting') {
    return `Thanks for trying those steps. Since ${product || 'the product'} still is not working, our support team should review it, including whether warranty options apply. Please keep the product unaltered until they reply.`;
  }
  if (PARTS_REQUEST.test(text) && !['manual', 'safety_data_sheet', 'specification_sheet'].includes(state.requestedDocument)) {
    return `I couldn't find parts information for ${product || 'that product'}${when}. Our support team can check whether parts are available for it.`;
  }
  const purchase = supportGoal ? supportGoal === 'purchase' : isProductPurchaseRequest(text);
  if (purchase && !['manual', 'safety_data_sheet', 'specification_sheet'].includes(state.requestedDocument)) {
    return `I couldn't verify a purchase option for ${product || 'that item'}${when}. For local availability, check the manufacturer's official sales or dealer information for your region.`;
  }
  const subject = /\b(?:manual|instructions? pdf)\b/i.test(text) || state.requestedDocument === 'manual' ? 'the requested instruction manual'
    : /\b(?:sds|safety data sheet)\b/i.test(text) || state.requestedDocument === 'safety_data_sheet' ? 'the requested safety data sheet'
    : state.requestedDocument === 'specification_sheet' ? 'the requested specification sheet'
    : state.requestedDocument === 'product_page' ? 'the requested official product page'
    : state.requestedDocument === 'document' ? 'a verified link for the requested resource'
    : /\b(?:warr?anty|warrenty|waranty|receipt|claim)\b/i.test(text) || state.warranty?.status === 'collecting' ? 'the warranty information needed for the next step'
    : /\b(?:order|shipping|delivery|tracking)\b/i.test(text) ? 'the order or delivery information needed for your request'
    : 'the product information needed to answer your question';
  const referenceType = isIdentityOnly(product, findProductIdentifier(product)) ? 'model' : 'product details';
  const forProduct = product ? ` for ${product}` : '';
  const opening = timeout
    ? `I couldn't finish checking ${subject}${forProduct} in time.`
    : unavailable
      ? `I could not retrieve ${subject}${forProduct} right now.`
      // Not an outage: saying "right now" would invite the customer to retry the same question.
      : `I couldn't find ${subject === 'the product information needed to answer your question' ? 'a verified answer to that question' : subject}${forProduct} in the information I can check.`;
  return `${opening} ${
    state.warranty?.status === 'collecting'
      ? 'The details already collected in this chat can be used for human review; this does not confirm a submitted or approved claim.'
      : product ? `You do not need to repeat the ${referenceType}. Our support team can review the remaining question here.`
        : 'Our support team can review the remaining question here.'
  }`;
}
