import { isProductPurchaseRequest } from '../intent/index.js';
import { findProductIdentifier, isIdentityOnly } from '../productReference/index.js';

/** Describe the actual missing capability without inventing facts or losing the known product. */
export function contextualFallback(question = '', state = {}, { timeout = false, supportGoal } = {}) {
  const product = String(state.productReference || '').replace(/[<>\[\]`*\r\n]/g, ' ').trim().slice(0, 200);
  const text = String(question);
  const purchase = supportGoal ? supportGoal === 'purchase' : isProductPurchaseRequest(text);
  if (purchase && !['manual', 'safety_data_sheet', 'specification_sheet'].includes(state.requestedDocument)) {
    return `I couldn't verify a purchase option for ${product || 'that item'} ${timeout ? 'within this response' : 'right now'}. For local availability, check the manufacturer's official sales or dealer information for your region.`;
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
  return `I could not retrieve ${subject}${product ? ` for ${product}` : ''}${timeout ? ' within this response' : ' right now'}. ${
    state.warranty?.status === 'collecting'
      ? 'The details already collected in this chat can be used for human review; this does not confirm a submitted or approved claim.'
      : product ? `You do not need to repeat the ${referenceType}. Our support team can review the remaining question here.`
        : 'Our support team can review the remaining question here.'
  }`;
}
