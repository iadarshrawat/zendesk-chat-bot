import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHeuristicQueryPlan, normalizeQueryPlan, isReplacementCase, isMissingAccessoryCase }
  from '../src/common/rag/queryPlan/index.js';
import { updateConversationState, prepareCurrentConversationState, hasCustomerProductReference }
  from '../src/common/messaging/context/index.js';

const missingRemote = 'I’m missing remote for my heater';
const modelQuestion = 'Could you please provide your heater’s model number?';

function initialCase() {
  return updateConversationState({}, missingRemote, buildHeuristicQueryPlan(missingRemote), {
    status: 'clarify', pendingQuestion: modelQuestion
  });
}

test('a model supplied to an identity question retains the missing-remote task even if the planner calls it a new overview', () => {
  const state = initialCase();
  assert.equal(buildHeuristicQueryPlan(missingRemote).requiresProductIdentity, true);
  const plan = normalizeQueryPlan({ intent: 'product_search', supportGoal: 'selection',
    topicChanged: true, turnType: 'new_question', semanticQuery: 'CZ2062 specifications and remote battery type',
    filters: { productName: 'CZ2062' }, requiresProductIdentity: true
  }, 'CZ2062', { conversationState: state });
  assert.equal(plan.topicChanged, false);
  assert.equal(plan.turnType, 'follow_up');
  assert.equal(plan.supportGoal, 'warranty');
  assert.equal(plan.requiresProductIdentity, false);
  assert.equal(plan.filters.productName, 'cz2062');
  assert.ok(plan.semanticQuery.includes(missingRemote));
  assert.ok(plan.semanticQuery.includes('Customer product: CZ2062'));
  assert.ok(!plan.semanticQuery.includes('battery type'));
  assert.ok(plan.alternativeQueries.some(query => query.includes('warranty coverage')));
});

test('the exact model correction keeps the case, replaces stale queries/filters and removes superseded model facts', () => {
  let state = initialCase();
  const first = buildHeuristicQueryPlan('CZ2062', { conversationState: state });
  first.caseFacts = [{ key: 'model', value: 'CZ2062', evidence: 'CZ2062' }];
  state = updateConversationState(state, 'CZ2062', first, { status: 'answered' });
  const question = 'sorry its CZ225ER';
  const plan = normalizeQueryPlan({ intent: 'knowledge', supportGoal: 'specification', topicChanged: true,
    turnType: 'new_question', filters: { productName: 'CZ2062', manufacturerBrand: 'Old Maker', category: 'Old category' },
    semanticQuery: 'CZ2062 remote CR2025 battery', alternativeQueries: ['CZ2062 remote availability']
  }, question, { conversationState: state });
  assert.equal(plan.topicChanged, false);
  assert.equal(plan.turnType, 'correction');
  assert.equal(plan.filters.productName, 'cz225er');
  assert.equal(plan.filters.manufacturerBrand, null);
  assert.equal(plan.filters.category, null);
  assert.equal(plan.supportGoal, 'warranty');
  assert.ok(plan.semanticQuery.includes(missingRemote));
  assert.ok(plan.semanticQuery.includes('CZ225ER'));
  assert.ok(!/CZ2062|CR2025/i.test([plan.semanticQuery, ...plan.alternativeQueries].join('\n')));
  state = updateConversationState(state, question, plan, { status: 'answered' });
  assert.equal(state.activeRequest, missingRemote);
  assert.equal(state.productReference, 'cz225er');
  assert.ok(state.facts.every(fact => !/CZ2062/i.test(fact.value)));
});

test('correcting a model in the original request retains purchase facts without rewriting their evidence', () => {
  const previous = { activeRequest: 'The CZ2062 remote is missing.', productReference: 'CZ2062',
    facts: [
      { key: 'model', value: 'CZ2062', evidence: 'CZ2062' },
      { key: 'purchase_date', value: '2026-04-10', evidence: 'I bought CZ2062 on 2026-04-10.' },
      { key: 'missing_accessory', value: 'remote', evidence: 'The CZ2062 remote is missing.' }
    ] };
  const question = 'Sorry, it is CZ225ER.';
  const plan = buildHeuristicQueryPlan(question, { conversationState: previous });
  const state = updateConversationState(previous, question, plan, { status: 'answered' });
  assert.equal(state.activeRequest, 'The cz225er remote is missing.');
  assert.equal(state.productReference, 'cz225er');
  assert.deepEqual(state.facts.map(fact => fact.key), ['purchase_date', 'missing_accessory']);
  assert.equal(state.facts.find(fact => fact.key === 'purchase_date').evidence, 'I bought CZ2062 on 2026-04-10.');
});

test('a genuinely new bare model starts a new topic instead of inheriting the old missing-remote task', () => {
  const previous = { activeRequest: missingRemote, productReference: 'CZ2062', requestedDocument: 'manual' };
  const plan = buildHeuristicQueryPlan('AB123', { conversationState: previous });
  assert.equal(plan.topicChanged, true);
  assert.equal(plan.filters.productName, 'ab123');
  assert.ok(!plan.semanticQuery.includes(missingRemote));
  assert.ok(!plan.semanticQuery.includes('CZ2062'));
  assert.equal(isMissingAccessoryCase('AB123', { conversationState: previous, plan }), false);
  const newQuestion = 'Sorry, what features does AB123 have?';
  const newPlan = normalizeQueryPlan({ topicChanged: true, semanticQuery: newQuestion,
    filters: { productName: 'AB123' } }, newQuestion, { conversationState: previous });
  assert.equal(newPlan.topicChanged, true);
  assert.equal(newPlan.semanticQuery, newQuestion);
});

test('replacement classifiers retain physical missing-accessory cases across model/correction and fact turns', () => {
  const state = initialCase();
  for (const question of [missingRemote, 'CZ2062', 'sorry its CZ225ER', 'I bought it six months ago.']) {
    assert.equal(isReplacementCase(question, { conversationState: state }), true, question);
    assert.equal(isMissingAccessoryCase(question, { conversationState: state }), true, question);
  }
  for (const question of ['I lost my remote.', 'The remote was not included.', 'The package arrived without the controller.']) {
    assert.equal(isMissingAccessoryCase(question), true, question);
  }
  assert.equal(isMissingAccessoryCase('CZ225ER', { history: `User: ${missingRemote}\nBot: What model do you have?` }), true);
});

test('the missing-accessory route excludes documents, general policy, procedures, specifications and a new issue', () => {
  const conversationState = { activeRequest: missingRemote, productReference: 'CZ225ER' };
  for (const question of [
    'Give me the manual for CZ225ER.', 'Where is the PDF link?', 'What is your replacement policy?',
    'How do I replace the remote battery?', 'What is the battery type?', 'Show the product page.',
    'Can you tell me where you got this information?', 'Comfort Zone pedestal fan',
    'How do I clean the heater?', 'The heater is making a noise.', 'Thanks',
    'How can I operate the heater without the remote?', 'How do I use it without the missing remote?',
    'I am missing the remote connection in my app.', 'The software remote access connection is missing.',
    'My remote is not missing.', 'I found the remote.'
  ]) assert.equal(isMissingAccessoryCase(question, { conversationState }), false, question);
  assert.equal(isReplacementCase('What is your warranty policy?'), false);
  assert.equal(isReplacementCase('What is your replacement policy?', { conversationState }), false);
  assert.equal(isMissingAccessoryCase('How can I get a replacement remote? I lost mine.', { conversationState }), true);
});

test('document identity and follow-up requests remain documents despite an earlier missing-remote case', () => {
  const conversationState = { activeRequest: missingRemote, productReference: '', requestedDocument: 'manual',
    pendingQuestion: 'Which product model do you need the manual for?' };
  const plan = { intent: 'knowledge', documentRequest: 'manual', turnType: 'follow_up' };
  assert.equal(isMissingAccessoryCase('CZ225ER', { conversationState, plan }), false);
  assert.equal(isMissingAccessoryCase('CZ225ER', { conversationState }), false);
  assert.equal(isMissingAccessoryCase('yes', { conversationState, plan }), false);
  assert.equal(isMissingAccessoryCase('My remote is missing.', {
    conversationState, plan: { topicChanged: true, documentRequest: 'none' }
  }), true);
  const normalized = normalizeQueryPlan({ intent: 'product_search', topicChanged: true,
    semanticQuery: 'CZ225ER product overview', filters: { productName: 'CZ225ER' }
  }, 'CZ225ER', { conversationState });
  assert.equal(normalized.documentRequest, 'manual');
  assert.equal(normalized.topicChanged, false);
  assert.equal(isMissingAccessoryCase('CZ225ER', { conversationState, plan: normalized }), false);
});

test('a missing accessory never bypasses current or retained safety symptoms', () => {
  for (const conversationState of [
    { activeRequest: 'The heater is smoking and its remote is missing.' },
    { activeRequest: missingRemote, facts: [{ key: 'symptom', value: 'sparks', evidence: 'There are sparks.' }] }
  ]) assert.equal(isMissingAccessoryCase('CZ225ER', { conversationState }), false);
  assert.equal(isMissingAccessoryCase('My remote is missing and the heater is overheating.'), false);
});

test('a bare yes never supplies or changes a model identifier or becomes a model-confirmation fact', () => {
  const previous = { activeRequest: missingRemote, productReference: 'CZ225ER' };
  const plan = normalizeQueryPlan({ intent: 'knowledge', turnType: 'follow_up',
    filters: { productName: 'CZ225ER' }, caseFacts: [{ key: 'confirmed_model', value: 'CZ225ER', evidence: 'yes' }]
  }, 'yes', { conversationState: previous });
  const state = updateConversationState(previous, 'yes', plan, { status: 'answered' });
  assert.equal(state.productReference, previous.productReference);
  assert.deepEqual(state.facts, []);
  assert.equal(plan.turnType, 'follow_up');
});

test('lost paperwork and a resolved missing accessory do not reopen accessory service review', () => {
  const conversationState = { activeRequest: missingRemote, productReference: 'CZ225ER' };
  assert.equal(isMissingAccessoryCase('My remote works but I lost the receipt.', { conversationState }), false);
  for (const question of ['ok', 'yes', 'what now']) {
    assert.equal(isMissingAccessoryCase(question, { conversationState,
      history: `User: ${missingRemote}\nUser: I found the remote.` }), false);
    assert.equal(isMissingAccessoryCase(question, { conversationState: { ...conversationState,
      facts: [{ key: 'resolution', value: 'I found the remote.', evidence: 'I found the remote.' }] } }), false);
  }
  assert.equal(isMissingAccessoryCase('I lost my remote again.', { conversationState,
    history: `User: ${missingRemote}\nUser: I found the remote.` }), true);
});

test('a planner cannot change the saved model by matching only a prefix of the customer identifier', () => {
  const previous = { activeRequest: missingRemote, productReference: 'CZ2062' };
  const state = updateConversationState(previous, 'Actually it is CZ225ER2.', {
    turnType: 'correction', filters: { productName: 'CZ225ER' }
  }, { status: 'answered' });
  assert.equal(state.productReference, 'CZ2062');
  assert.equal(state.activeRequest, missingRemote);
});

test('generation receives the corrected product now while an unanswered purchase-date question remains', () => {
  const previous = { activeRequest: 'The CZ2062 remote is missing.', productReference: 'CZ2062',
    pendingQuestion: 'When did you purchase the heater?',
    facts: [{ key: 'model', value: 'CZ2062', evidence: 'CZ2062' }]
  };
  const question = 'Sorry its CZ225ER';
  const plan = buildHeuristicQueryPlan(question, { conversationState: previous });
  const current = prepareCurrentConversationState(previous, question, plan);
  assert.equal(current.productReference, 'cz225er');
  assert.equal(current.activeRequest, 'The cz225er remote is missing.');
  assert.deepEqual(current.facts, []);
  assert.equal(current.pendingQuestion, previous.pendingQuestion);
  assert.equal(previous.productReference, 'CZ2062');
});

test('current-turn preparation clears a satisfied identity question and retains supplied purchase facts with their context', () => {
  const prior = initialCase();
  const modelPlan = buildHeuristicQueryPlan('CZ2062', { conversationState: prior });
  const suppliedModel = prepareCurrentConversationState(prior, 'CZ2062', modelPlan);
  assert.equal(suppliedModel.productReference, 'cz2062');
  assert.equal(suppliedModel.pendingQuestion, '');
  const purchaseState = { ...suppliedModel, pendingQuestion: 'When did you purchase it?' };
  const question = 'I purchased it on 2026-04-10.';
  const purchasePlan = { turnType: 'follow_up', filters: { productName: 'CZ2062' },
    caseFacts: [{ key: 'purchase_date', value: '2026-04-10', evidence: question }]
  };
  const current = prepareCurrentConversationState(purchaseState, question, purchasePlan);
  assert.equal(current.productReference, 'cz2062');
  assert.equal(current.pendingQuestion, purchaseState.pendingQuestion);
  assert.equal(current.facts[0].value, '2026-04-10');
  const newTopic = prepareCurrentConversationState(purchaseState, 'AB123', {
    turnType: 'new_question', topicChanged: true, filters: { productName: 'AB123' }
  });
  assert.equal(newTopic.pendingQuestion, '');
  assert.equal(newTopic.activeRequest, 'AB123');
});

test('customer product-reference validation is bounded and a bare yes is not a supplied identifier', () => {
  assert.equal(hasCustomerProductReference('Sorry, it is CZ225ER.', 'cz225er'), true);
  assert.equal(hasCustomerProductReference('It is CZ225ER2.', 'CZ225ER'), false);
  assert.equal(hasCustomerProductReference('yes', 'CZ225ER'), false);
  assert.equal(hasCustomerProductReference('CZ225ER', undefined), false);
});
