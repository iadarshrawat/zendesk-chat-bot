import assert from 'node:assert/strict';
import test from 'node:test';
import { missingAccessoryResolution } from '../src/common/rag/supportResolution/index.js';

function resolve(question, conversationState = {}, extra = {}) {
  const plan = { filters: { productName: 'CZ225ER' }, turnType: 'follow_up', topicChanged: false, ...extra.plan };
  return missingAccessoryResolution({ question, conversationState, history: extra.history || '', rag: { plan } });
}

test('missing-part review names only a customer-supplied identity, never a catalog or assistant guess', () => {
  const question = 'My heater remote is missing.';
  const guessed = resolve(question);
  assert.equal(guessed.status, 'clarify');
  assert.equal(guessed.offerAgent, false);
  assert.ok(!guessed.reply.includes('CZ225ER'));
  const exampleOnly = resolve(question, {}, { history: 'Bot: Your model might be CZ225ER.' });
  assert.equal(exampleOnly.status, 'clarify');
  const supplied = resolve('My CZ225ER remote is missing.');
  assert.equal(supplied.offerAgent, true);
  assert.ok(supplied.reply.includes('CZ225ER'));
  assert.equal(supplied.warrantyStatus, 'requires_verification');
});

test('an older model in history cannot override the corrected saved case on a purchase-detail answer', () => {
  const state = { activeRequest: 'My heater remote is missing.', productReference: 'CZ225ER' };
  const result = resolve('I bought it six months ago.', state, {
    history: 'User: CZ2062\nUser: sorry its CZ225ER', plan: { filters: { productName: 'CZ2062' } }
  });
  assert.equal(result.offerAgent, true);
  assert.match(result.reply, /CZ225ER/);
  assert.doesNotMatch(result.reply, /CZ2062/);
});

test('a guessed model prefix does not match a different supplied model', () => {
  const result = resolve('My CZ225ERB remote is missing.');
  assert.equal(result.status, 'clarify');
  assert.ok(!result.reply.includes('CZ225ER'));
});

test('missing/lost accessory review does not hijack manuals, operation, safety or resolved cases', () => {
  const state = { activeRequest: 'My heater remote is missing.', productReference: 'CZ225ER' };
  for (const question of [
    'Please give me its manual.', 'How can I operate the heater without the remote?',
    'How do I replace the battery?', 'The heater is smoking.', 'I found the remote.'
  ]) assert.equal(resolve(question, state), null, question);
});
