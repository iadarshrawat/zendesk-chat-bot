import assert from 'node:assert/strict';
import test from 'node:test';
import { modelReferenceVariants, resolveProductReference } from '../src/common/rag/productIdentity/index.js';
import { isSupportHoursQuestion, mightRequestHumanSupport } from '../src/common/messaging/intent/index.js';
import { acceptsPendingAgentOffer, requestsHumanDirectly, hasAgentOfferQuestion } from '../src/common/messaging/handoff/index.js';
import { warrantyCandidate, mergeWarrantyEvidence, warrantyIntakeReply, normalizeWarranty } from '../src/common/messaging/warranty/index.js';
import { applyDialogGuard, updateDialog, findCallbackPhone, caseSummaryLines } from '../src/common/messaging/dialog/index.js';
import { combineUnansweredMessages, isSupersedableMessage } from '../src/common/messaging/burst/index.js';
import { normalizeConversationState, updateConversationState, prepareCurrentConversationState } from '../src/common/messaging/context/index.js';
import { outsidePlannedProductScope } from '../src/common/messaging/productScope/index.js';
import { allowedEvidenceLabels } from '../src/common/rag/evidenceLabels/index.js';

const product = id => ({ productId: id, modelIds: [id], alternateProductIds: [], productName: `Heater ${id}` });

test('retail label suffixes resolve to the catalog model, preferring the most specific stem', () => {
  for (const [typed, catalog] of [
    ['CZ40EBK-EC', 'CZ40E'], ['CZ260EREC', 'CZ260ER'], ['CZ798BKCN', 'CZ798BK'], ['CZ2062c', 'CZ2062'], ['CZ12360-EC', 'CZ12360']
  ]) {
    const result = resolveProductReference(typed, [product(catalog), product('CZ999')]);
    assert.equal(result.status, 'resolved', typed);
    assert.equal(result.products[0].productId, catalog, typed);
  }
  const specific = resolveProductReference('CZ40EBK-EC', [product('CZ40E'), product('CZ40EBK'), product('CZ40EW')]);
  assert.deepEqual(specific.products.map(item => item.productId), ['CZ40EBK']);
  // A bare stem may match a single colour variant in the catalog.
  assert.equal(resolveProductReference('CZ260ER', [product('CZ260ERBK')]).status, 'resolved');
  // Plain words and unrelated models never resolve through stems.
  assert.equal(resolveProductReference('heater', [product('CZ40E')]).status, 'unresolved');
  assert.equal(resolveProductReference('CZ41E', [product('CZ40E')]).status, 'unresolved');
  assert.deepEqual(modelReferenceVariants('TH001'), ['th001']);
});

test('typos and phone requests reach the hours reply and the human-request check', () => {
  assert.equal(isSupportHoursQuestion('Hello what is you operating hours'), true);
  assert.equal(isSupportHoursQuestion('what is you favourite heater'), false);
  // A space before the question mark used to defeat the match and send the question to the fallback.
  for (const text of ['what is you working hours ?', 'what are your hours ?', 'business hours !', 'Hi there, what are your hours? thanks',
    'are you open on Sunday?', 'what time do you close today?', 'what are your hours today', 'business hours on saturday',
    'what are your working hours on weekends', 'are you open', 'is your support team open tomorrow?']) {
    assert.equal(isSupportHoursQuestion(text), true, text);
  }
  for (const text of ['how many hours can the heater run?', 'are you open to returns?', 'today', 'when do you close the ticket?',
    'what are the operating hours of the fan?', 'my heater stops after 2 hours on sunday']) {
    assert.equal(isSupportHoursQuestion(text), false, text);
  }
  for (const text of ['Call me!!!!', 'can someone call me back', 'I want a callback', 'phone number please']) {
    assert.equal(mightRequestHumanSupport(text), true, text);
  }
  assert.equal(mightRequestHumanSupport('what is this part called'), false);
});

test('a pending invitation accepts natural yes replies but not hedged or new questions', () => {
  for (const text of ['Yes please god bless', 'yes, I would like a human agent', 'Sure thing', 'ok', 'yess', 'haan ji']) {
    assert.equal(acceptsPendingAgentOffer(text), true, text);
  }
  for (const text of ['yes but first send the manual', 'ok, how do I reset it?', 'no', 'maybe later', 'please send the manual',
    'yes the fan is oscillating but not heating and I tried everything you suggested in the manual already, what now']) {
    assert.equal(acceptsPendingAgentOffer(text), false, text);
  }
  for (const text of ['Agent', 'human', 'real person please', 'I need a human', 'connect me to an agent', 'hi, representative please']) {
    assert.equal(requestsHumanDirectly(text), true, text);
  }
  for (const text of ['cleaning agent', 'what does an agent do?', 'The person who sold it said it was new']) {
    assert.equal(requestsHumanDirectly(text), false, text);
  }
  // An offer after a dash is still recognised as a generated offer to replace.
  assert.equal(hasAgentOfferQuestion("I can't fix this here — in that case we can connect you with our support team."), true);
});

test('availability and spare-part questions do not start warranty intake; a defective-unit replacement does', () => {
  for (const text of [
    "I'd like to know if the Mini Ceramic heater is discontinued or just out of stock. Mine just broke last night and i'd like to replace it.",
    "if I can't get a replacement part, I will not be buying any products from Comfort Zone",
    'not damage, lost bottom base',
    'I need a replacement'
  ]) assert.equal(warrantyCandidate(text, {}), false, text);
  for (const text of ['My heater stopped working and I want a replacement', 'I want to file a warranty claim', 'Here is my receipt']) {
    assert.equal(warrantyCandidate(text, {}), true, text);
  }
});

test('warranty intake records short direct answers and stops asking after two attempts', () => {
  const fact = (field, value) => ({ field, value, evidence: value, source: 'text', confidence: 'high' });
  let state = mergeWarrantyEvidence({}, { intent: 'claim', facts: [fact('model', 'EX100'), fact('issue', 'does not heat')] },
    { text: 'EX100 does not heat', messageId: 'one' });
  state = normalizeWarranty({ ...state, unavailable: ['receipt', 'purchaseDate'] });
  let prepared = warrantyIntakeReply(state);
  assert.equal(prepared.state.lastAsked, 'retailer');
  assert.match(prepared.result.reply, /Which retailer/);

  // The extractor missed a one-word answer; the direct reply is still recorded.
  const answered = mergeWarrantyEvidence(prepared.state, { intent: 'claim', facts: [] }, { text: 'Walmart', messageId: 'two' });
  assert.equal(answered.details.retailer.value, 'Walmart');
  assert.equal(warrantyIntakeReply(answered).state.status, 'ready_for_review');

  // "I don't know" marks the field unavailable instead of asking again.
  const unknown = mergeWarrantyEvidence(prepared.state, { intent: 'claim', facts: [] }, { text: "I don't remember", messageId: 'three' });
  assert.ok(unknown.unavailable.includes('retailer'));

  // An unhelpful reply gets one more, differently worded ask, then human review.
  const stillMissing = mergeWarrantyEvidence(prepared.state, { intent: 'claim', facts: [] }, { text: 'yes', messageId: 'four' });
  prepared = warrantyIntakeReply(stillMissing);
  assert.match(prepared.result.reply, /still need one detail/);
  prepared = warrantyIntakeReply(prepared.state);
  assert.equal(prepared.state.status, 'ready_for_review');
  assert.match(prepared.result.reply, /Retailer: customer cannot supply it/);
});

test('a second fallback is replaced by a case summary and an agent offer, never the same text', () => {
  const state = normalizeConversationState({
    productReference: 'CZ230ER', activeRequest: 'My heater will not turn on',
    dialog: { fallbackStreak: 1, callbackPhone: '929-365-0130' }
  });
  const result = { status: 'insufficient', informationNeeded: 'knowledge', reply: 'I could not retrieve the product information.', offerAgent: false };
  assert.equal(applyDialogGuard(result, state), 'repeated_fallback');
  assert.equal(result.offerAgent, true);
  assert.match(result.reply, /Product: CZ230ER/);
  assert.match(result.reply, /Request: My heater will not turn on/);
  assert.match(result.reply, /Callback number: 929-365-0130/);
  assert.doesNotMatch(result.reply, /could not retrieve/);

  const first = { status: 'insufficient', informationNeeded: 'knowledge', reply: 'Gap.' };
  assert.equal(applyDialogGuard(first, normalizeConversationState({})), null);
  assert.equal(first.reply, 'Gap.');
});

test('the same question asked again gets a way forward instead of a silent loop', () => {
  const question = 'Which model is printed on the label?';
  const asked = updateDialog({}, { status: 'clarify', reply: question, pendingQuestion: question });
  assert.deepEqual(asked.askedQuestions, [question]);
  assert.equal(asked.clarifyStreak, 1);
  const repeat = { status: 'clarify', reply: question, pendingQuestion: question };
  assert.equal(applyDialogGuard(repeat, { dialog: asked }), 'repeated_question');
  assert.match(repeat.reply, /reply “agent”/);
  assert.equal(repeat.pendingQuestion, question);
});

test('dialog memory survives topic changes, ignores pre-generation previews and captures callback numbers', () => {
  const previous = normalizeConversationState({ dialog: { fallbackStreak: 2, askedQuestions: ['Which model?'] } });
  const preview = prepareCurrentConversationState(previous, 'call me at 929-365-0130', { filters: {} });
  assert.equal(preview.dialog.fallbackStreak, 2);
  assert.equal(preview.dialog.callbackPhone, '929-365-0130');
  const next = updateConversationState(previous, 'New question about fans', { topicChanged: true, filters: {} },
    { status: 'answered', reply: 'Here is the fan answer.' });
  assert.equal(next.dialog.fallbackStreak, 0);
  assert.deepEqual(next.dialog.askedQuestions, ['Which model?']);
  assert.equal(findCallbackPhone('my serial is 9293650130'), '');
  assert.equal(findCallbackPhone('please call 929 365 0130'), '929-365-0130');
  assert.deepEqual(caseSummaryLines({}), []);
});

test('a quick burst is answered as one question and controls are never folded', () => {
  const history = 'Bot: Welcome to Comfort Zone Support.\nUser: hi\nUser: my heater CZ230ER\nis making noise';
  const combined = combineUnansweredMessages(history, 'and it smells');
  assert.equal(combined.combined, 2);
  assert.equal(combined.question, 'hi\nmy heater CZ230ER\nis making noise\nand it smells');
  assert.equal(combined.history, 'Bot: Welcome to Comfort Zone Support.');
  assert.equal(combineUnansweredMessages('Bot: Hello\nUser: hi\nBot: How can I help?', 'heater').combined, 0);

  const text = value => ({ content: { type: 'text', text: value } });
  assert.equal(isSupersedableMessage(text('my heater is broken')), true);
  for (const control of ['yes', 'no thanks', 'agent', 'call me', 'what are your hours', 'I cannot see the form']) {
    assert.equal(isSupersedableMessage(text(control)), false, control);
  }
  assert.equal(isSupersedableMessage({ content: { type: 'image', mediaUrl: 'https://media.smooch.io/x.png' } }), false);
});

test('a CZ model is never rejected as another manufacturer by a planner guess', () => {
  assert.equal(outsidePlannedProductScope('Comfort Zone', { productScope: 'out_of_scope', filters: { productName: 'CZ2062' } }), false);
  assert.equal(outsidePlannedProductScope('Comfort Zone', {
    productScope: 'out_of_scope', filters: { productName: 'CZ2062', manufacturerBrand: 'Lasko' }
  }), true);
  assert.equal(outsidePlannedProductScope('Comfort Zone', { productScope: 'out_of_scope', filters: { productName: 'BD123' } }), true);
});

test('the configured service policy is a citable evidence label', () => {
  assert.deepEqual(allowedEvidenceLabels({ sources: [{ label: 'SERVICE POLICY' }, { label: 'PRODUCT 1' }] }), ['SERVICE POLICY', 'PRODUCT 1']);
});
