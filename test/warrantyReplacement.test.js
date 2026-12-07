import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHeuristicQueryPlan } from '../src/common/rag/queryPlan/index.js';
import { updateConversationState } from '../src/common/messaging/context/index.js';

test('replacement requests keep their procedure and product while adding warranty/service evidence recovery', () => {
  for (const question of [
    'How do I replace the fuse in model CZ6C?',
    'I need a replacement blade for model CZ6C.',
    'Can you help with replacing the motor in model CZ6C?',
    'Are spare parts available for model CZ6C?'
  ]) {
    const plan = buildHeuristicQueryPlan(question);
    assert.equal(plan.supportGoal, 'warranty');
    assert.equal(plan.filters.productName, 'cz6c');
    assert.ok(plan.semanticQuery.includes(question));
    assert.equal(plan.alternativeQueries.length, 1);
    assert.ok(plan.alternativeQueries[0].includes(question));
    assert.match(plan.alternativeQueries[0], /warranty coverage/);
    assert.match(plan.alternativeQueries[0], /authorized replacement\/service/);
  }
});

test('a manual-only request does not become a warranty or purchase-intake request', () => {
  const question = 'Please give me the manual for model CZ6C.';
  const plan = buildHeuristicQueryPlan(question);
  assert.equal(plan.documentRequest, 'manual');
  assert.notEqual(plan.supportGoal, 'warranty');
  assert.deepEqual(plan.alternativeQueries, []);
});

test('purchase-date corrections stay with the active replacement case without becoming verified coverage', () => {
  const question = 'The blade in model CZ6C needs replacement.';
  let state = updateConversationState({}, question, buildHeuristicQueryPlan(question), {
    status: 'clarify', pendingQuestion: 'When did you purchase it?'
  });
  assert.equal(state.productReference, 'cz6c');
  for (const [message, date] of [
    ['I purchased it on 2026-05-10.', '2026-05-10'],
    ['Correction: I purchased it on 2025-05-10.', '2025-05-10']
  ]) {
    const plan = buildHeuristicQueryPlan(message, { conversationState: state });
    plan.caseFacts = [
      { key: 'purchase_date', value: date, evidence: message },
      { key: 'warranty_status', value: 'verified eligible', evidence: message }
    ];
    state = updateConversationState(state, message, plan, { status: 'answered' });
    assert.equal(state.activeRequest, question);
    assert.equal(state.productReference, 'cz6c');
    assert.deepEqual(state.facts.map(({ key, value }) => ({ key, value })), [
      { key: 'purchase_date', value: date }
    ]);
    assert.ok(plan.semanticQuery.includes('Customer product: cz6c'));
    assert.ok(plan.semanticQuery.includes('replacement'));
  }
});
