import { isMissingAccessoryCase } from '../queryPlan/index.js';
import { customerMessages } from '../../../lib/message/index.js';
import { hasCustomerProductReference } from '../../messaging/context/index.js';

function knownCustomerProduct(question, history, conversationState, plan) {
  const supplied = String(plan.filters?.productName || '').trim().slice(0, 200);
  const customerTurns = [...String(history || '').matchAll(
    /(?:^|\n)(?:User|Customer):\s*([\s\S]*?)(?=\n(?:Bot|Assistant|User|Customer):|$)/gi
  )].map(turn => turn[1]);
  // Product evidence and assistant examples cannot establish what the customer
  // owns. Prefer the current supplied reference, then the saved customer case.
  if (supplied && hasCustomerProductReference(question, supplied)) return supplied;
  const saved = !plan.topicChanged ? String(conversationState.productReference || '').trim().slice(0, 200) : '';
  if (saved) return saved;
  // Older customer history can repair an unavailable case read, but cannot
  // override a corrected saved product or establish a new topic's identity.
  if (!plan.topicChanged && plan.turnType !== 'correction' && supplied &&
    customerTurns.some(text => hasCustomerProductReference(text, supplied))) return supplied;
  return '';
}

/**
 * A missing physical accessory needs fulfillment/warranty review, not unrelated
 * operating instructions or an invented stock/coverage conclusion. This only
 * prepares an answer; durable offers and consent stay in the handoff service.
 */
export function missingAccessoryResolution({ question, history = '', conversationState = {}, rag }) {
  if (!isMissingAccessoryCase(question, { history, conversationState, plan: rag.plan })) return null;
  const product = knownCustomerProduct(question, history, conversationState, rag.plan);
  if (!product) {
    const clarification = customerMessages.missingAccessoryProductQuestion;
    return {
      status: 'clarify', rawStatus: 'clarify', informationNeeded: 'customer',
      reply: clarification, pendingQuestion: clarification, offerAgent: false,
      sourceLabels: [], validationReason: null, backendWorkflow: 'missing_accessory_identity'
    };
  }
  // Plain customer-provided identity only; no new product specs or policy facts.
  const displayProduct = product.replace(/[\r\n\t<>\[\]`*]/g, ' ').trim();
  return {
    status: 'conversation', rawStatus: 'conversation', informationNeeded: 'none',
    reply: customerMessages.missingAccessoryReview(displayProduct), pendingQuestion: null,
    offerAgent: true, sourceLabels: [], validationReason: null,
    backendWorkflow: 'missing_accessory_review', warrantyStatus: 'requires_verification'
  };
}
