import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
process.env.BOT_SUPPORT_MODE = 'live';
const { createReplyPipeline } = await import('../src/services/rag/replyPipeline/index.js');
const { buildHeuristicQueryPlan } = await import('../src/common/rag/queryPlan/index.js');
import { customerMessages } from '../src/lib/message/index.js';

// Run the production dispatcher, customer processor, case updates, reply pipeline,
// intake validation and transfer state machine. Only external I/O is replaced.
const fixture = {
  caseState: {}, handoff: null, history: '', beforeTurn: '', sent: [], forms: [], transfers: [],
  owner: 'test-bot', retrievals: 0, answerCalls: 0
};
fixture.pipeline = createReplyPipeline({
  retrieveKnowledge: async ({ question, history, conversationState }) => {
    fixture.retrievals += 1;
    const plan = buildHeuristicQueryPlan(question, { history, conversationState });
    return { plan, context: 'A neighboring-model source says its remote uses a CR2025 battery.',
      sources: [{ label: 'SOURCE 1', type: 'document' }], hasResults: true, errors: [],
      products: [], chunks: [], productIdentity: { status: 'unresolved' }, recoveryAttempted: false };
  },
  generateAnswer: async () => {
    fixture.answerCalls += 1;
    // This well-formed but unhelpful answer used to pass label-only validation.
    return { content: [{ type: 'text', text: JSON.stringify({ status: 'answered',
      reply: 'Replacement remotes are unavailable through our support channels. Check the remote battery compartment.',
      sourceLabels: ['SOURCE 1'], pendingQuestion: null, informationNeeded: 'none', offerAgent: false }) }] };
  },
  recoverKnowledge: async () => { throw new Error('A physical replacement review does not require repeated public retrieval'); },
  searchWeb: async () => { throw new Error('Public search cannot authorize fulfillment or verify private warranty coverage'); },
  logger: { log() {}, warn() {} }
});
globalThis.missingAccessoryFixture = fixture;
const modules = new Map([
  ['../src/services/rag/replies/index.js', `
    export function getBrandFromWidgetId() { return 'Mr Brand'; }
    export async function generateReplyWithClaude(...args) { return globalThis.missingAccessoryFixture.pipeline(...args); }
  `],
  ['../src/models/conversationState/index.js', `
    export async function loadConversationState() { return structuredClone(globalThis.missingAccessoryFixture.caseState); }
    export async function saveConversationState(id, state) { globalThis.missingAccessoryFixture.caseState = structuredClone(state); }
  `],
  ['../src/models/handoff/index.js', `
    export async function loadHandoff() { return structuredClone(globalThis.missingAccessoryFixture.handoff); }
    export async function saveHandoff(previous, next) {
      const state = { ...next, revision: (previous?.revision || 0) + 1 };
      globalThis.missingAccessoryFixture.handoff = structuredClone(state);
      return state;
    }
  `],
  ['../src/services/messaging/messages/index.js', `
    export async function getConversationHistory() { return globalThis.missingAccessoryFixture.beforeTurn; }
    export async function sendTypingIndicator() {}
    export async function sendSunshineMessage(id, message) {
      const fixture = globalThis.missingAccessoryFixture;
      fixture.sent.push(message);
      fixture.history += '\\nBot: ' + (typeof message === 'string' ? message : message.text);
      return { messages: [{ id: 'reply-' + fixture.sent.length }] };
    }
    export async function sendSunshineForm(id, fields, options) {
      const fixture = globalThis.missingAccessoryFixture;
      fixture.forms.push({ fields, options });
      return { messages: [{ id: 'form-' + fixture.forms.length }] };
    }
  `],
  ['../src/services/escalation/intent/index.js', `
    export async function wantsHumanSupport() { return false; }
  `],
  ['../src/api/zendesk/client/index.js', `export async function createZendeskClient() { return {}; }`],
  ['../src/api/zendesk/customObjects/index.js', `
    export async function fetchEscalationCategories() { return { data: { custom_object_records: [] } }; }
  `],
  ['../src/api/sunshine/client/index.js', `export function createSunshineClient() { return {}; }`],
  ['../src/api/sunshine/conversations/index.js', `
    export async function passConversationControl(client, id, metadata) {
      globalThis.missingAccessoryFixture.transfers.push({ id, metadata });
      globalThis.missingAccessoryFixture.owner = 'agentWorkspace';
      return { status: 200 };
    }
    export async function fetchSunshineConversation(client, id) {
      return { data: { conversation: { id, activeSwitchboardIntegration: globalThis.missingAccessoryFixture.owner } } };
    }
  `],
  ['../src/services/businessHours/index.js', `
    export async function isWithinBusinessHours() { return { withinHours: true, verified: true }; }
  `]
].map(([path, source]) => [new URL(path, import.meta.url).href, source]));
const hooks = registerHooks({ load(url, context, nextLoad) {
  return modules.has(url) ? { format: 'module', shortCircuit: true, source: modules.get(url) } : nextLoad(url, context);
} });
const { processMessageEvent } = await import('../src/services/messaging/dispatch/index.js');
test.after(() => { hooks.deregister(); delete globalThis.missingAccessoryFixture; });
let sequence = 0;
function event(text) {
  sequence += 1;
  return { id: `event-${sequence}`, createdAt: new Date().toISOString(), payload: {
    conversation: { id: 'missing-accessory-case', brandId: 'test-brand', activeSwitchboardIntegration: fixture.owner },
    message: { id: `message-${sequence}`, author: { type: 'user', userId: 'test-customer' }, content: { type: 'text', text } }
  } };
}
async function turn(text) {
  fixture.beforeTurn = fixture.history;
  fixture.history += `\nUser: ${text}`;
  await processMessageEvent(event(text));
  const latest = fixture.sent.at(-1);
  return typeof latest === 'string' ? latest : latest.text;
}

test('missing remote, corrected model and Yes reach one validated intake/transfer without irrelevant generated advice', async () => {
  const clarification = await turn('I’m missing remote for my heater');
  assert.match(clarification, /product or model/i);
  assert.equal(fixture.forms.length, 0);
  assert.equal(fixture.handoff, null);

  const first = await turn('CZ2062');
  assert.match(first, /cz2062/i);
  assert.match(first, /verify any applicable warranty coverage/i);
  assert.equal(fixture.sent.at(-1).quickReplies, undefined);
  assert.equal(fixture.handoff.data.offerStage, 'invitation');
  assert.equal(fixture.handoff.status, 'offer_pending');
  const originalAttempt = fixture.handoff.attemptId;

  const corrected = await turn('sorry its CZ225ER');
  assert.match(corrected, /cz225er/i);
  assert.doesNotMatch(corrected, /CZ2062|CR2025|battery compartment|unavailable through|coordinate with/i);
  assert.equal(fixture.caseState.productReference.toLowerCase(), 'cz225er');
  assert.equal(fixture.caseState.activeRequest, 'I’m missing remote for my heater');
  assert.equal(fixture.handoff.status, 'offer_pending');
  assert.notEqual(fixture.handoff.attemptId, originalAttempt);
  assert.equal(fixture.answerCalls, 0);
  assert.equal(fixture.retrievals, 3);

  await turn('yes');
  assert.equal(fixture.forms.length, 0);
  assert.equal(fixture.handoff.data.offerStage, 'confirmation');
  assert.deepEqual(fixture.sent.at(-1).quickReplies, customerMessages.confirmationButtons);
  await turn(customerMessages.confirmationButtons[0]);
  assert.equal(fixture.forms.length, 1);
  assert.equal(fixture.handoff.status, 'form_pending');
  assert.equal(fixture.transfers.length, 0);
  assert.equal(fixture.retrievals, 3);
  await turn('yes');
  assert.equal(fixture.forms.length, 1);

  const submission = event('');
  submission.payload.message.quotedMessage = { message: { id: fixture.handoff.formMessageId } };
  submission.payload.message.content = { type: 'formResponse', fields: [
    { name: 'name', text: 'Test Customer' }, { name: 'email', email: 'customer@example.test' },
    { name: 'category', select: [{ name: fixture.handoff.data.categories[0].name }] },
    { name: 'description', text: 'Missing heater remote; corrected model CZ225ER. Please review replacement and warranty options.' }
  ] };
  await processMessageEvent(submission);
  assert.equal(fixture.transfers.length, 1);
  assert.equal(fixture.handoff.status, 'transferred');
  await processMessageEvent(submission);
  assert.equal(fixture.transfers.length, 1);
});
