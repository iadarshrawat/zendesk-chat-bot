import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';
import { updateConversationState } from '../src/common/messaging/context/index.js';
import { asksForOwnSupportForm, recommendsOwnSupportContact, withoutOwnSupportFormDirections }
  from '../src/common/messaging/handoff/index.js';

const history = `User: I'm missing remote for my heater
Bot: Which model do you have?
User: CZ225ER
Bot: Reach out to Mr. Brands through our request form to review replacement options.
User: can you tell me from where you get this data?
Bot: Mr Brand maintains support information for the brands we cover.`;
const conversationState = {
  activeRequest: "I'm missing remote for my heater", productReference: 'CZ225ER', requestedDocument: 'none',
  facts: [{ key: 'model', value: 'CZ225ER', evidence: 'CZ225ER' }]
};

test('the reported form-location follow-ups go directly to the chat offer without retrieving product knowledge', async () => {
  for (const question of ['from where i get request form ?', 'i did not find the form']) {
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => { throw new Error('Our intake is not a product/website lookup'); },
      generateAnswer: async () => { throw new Error('The backend owns intake guidance'); }
    });
    const result = await pipeline('Mr Brand', history, question, { conversationState, detailed: true });
    assert.equal(result.offerAgent, true);
    assert.equal(result.pendingQuestion, null);
    assert.equal(result.diagnostics.answerCalls, 0);
    assert.equal(result.diagnostics.webSearchCalls, 0);
    assert.ok(!/https?:|www\.|website/i.test(result.reply));
    const state = updateConversationState(conversationState, question, result.plan, result);
    assert.equal(state.productReference, 'CZ225ER');
    assert.equal(state.activeRequest, conversationState.activeRequest);
    assert.deepEqual(state.facts, [{ ...conversationState.facts[0], messageId: '' }]);
  }
});

test('explicit own-business forms and configured business aliases use the same workflow', () => {
  assert.equal(asksForOwnSupportForm('Where is the Mr Brand request form?'), true);
  assert.equal(asksForOwnSupportForm('Can you show me Example Company support form?', { supportNames: ['Example Company'] }), true);
  assert.equal(recommendsOwnSupportContact('Please contact Example Company to arrange service.', ['Example Company']), true);
  assert.equal(recommendsOwnSupportContact('Please contact Example Company Two to arrange service.', ['Example Company One']), false);
});

test('documents, other organizations, provenance and negated form requests remain ordinary information requests', () => {
  for (const question of [
    'Where is the manual link for CZ225ER?', 'Where is the PDF download link?',
    'Where is the link?', 'Where is the retailer request form?',
    'Where is the manufacturer form?', 'Please show the Amazon returns form.',
    'Do not send me the form.', 'I am not looking for the form.',
    'Where did you get this request form information?'
  ]) assert.equal(asksForOwnSupportForm(question, { history }), false, question);
  assert.equal(asksForOwnSupportForm('Where is the form?'), false);
  assert.equal(asksForOwnSupportForm('Where is the form?', {
    history: `${history}\nBot: Visit the manufacturer support portal to submit their form.`
  }), false);
});

test('a recent chat offer remains usable after a brief source question without creating consent', () => {
  assert.equal(asksForOwnSupportForm('I cannot find the form', { history:
    "Bot: If you'd like, I can help you connect with our support team here. Would you like to continue?\nUser: Where is this data from?\nBot: The product manual describes the remote."
  }), true);
});

test('own website/form directions are removed while documented safety and product help remain', () => {
  const text = 'The model is CZ225ER. Unplug the heater, then contact Mr. Brands through our request form. Have your proof of purchase ready when you submit.';
  assert.equal(withoutOwnSupportFormDirections(text), 'The model is CZ225ER.\n\nUnplug the heater.');
  for (const guidance of [
    'Download the manual from the Mr Brand website.',
    'Visit the Mr Brand website to view the product details.',
    'Visit our website to browse products.',
    'Visit the Example Maker support portal to submit their request form.',
    'You do not need to contact Mr Brand through a request form.'
  ]) assert.equal(withoutOwnSupportFormDirections(guidance), guidance);
});
