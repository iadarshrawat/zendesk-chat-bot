import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
process.env.BOT_SUPPORT_MODE = 'live';
process.env.ORDER_FEED_URL = 'https://feed.example.test/orders.csv';
import { customerMessages } from '../src/lib/message/index.js';

// Run the production dispatcher and customer processor with the real order
// workflow and handoff state machine. Only external I/O is replaced.
const fixture = { caseState: {}, handoff: null, history: '', beforeTurn: '', sent: [], answerCalls: 0, owner: 'test-bot' };
globalThis.orderFlowFixture = fixture;
const modules = new Map([
  ['../src/services/rag/replies/index.js', `
    export function getBrandFromWidgetId() { return 'Mr Brand'; }
    export async function generateReplyWithClaude() {
      globalThis.orderFlowFixture.answerCalls += 1;
      return { status: 'answered', reply: globalThis.orderFlowFixture.nextAnswer || 'Generated answer.', sourceLabels: [],
        informationNeeded: 'none', offerAgent: false };
    }
  `],
  ['../src/models/conversationState/index.js', `
    export async function loadConversationState() { return structuredClone(globalThis.orderFlowFixture.caseState); }
    export async function saveConversationState(id, state) { globalThis.orderFlowFixture.caseState = structuredClone(state); }
  `],
  ['../src/models/handoff/index.js', `
    export async function loadHandoff() { return structuredClone(globalThis.orderFlowFixture.handoff); }
    export async function saveHandoff(previous, next) {
      const state = { ...next, revision: (previous?.revision || 0) + 1 };
      globalThis.orderFlowFixture.handoff = structuredClone(state);
      return state;
    }
  `],
  ['../src/services/messaging/messages/index.js', `
    export async function getConversationHistory() { return globalThis.orderFlowFixture.beforeTurn; }
    export async function sendTypingIndicator() {}
    export async function sendSunshineMessage(id, message) {
      const fixture = globalThis.orderFlowFixture;
      fixture.sent.push(message);
      fixture.history += '\\nBot: ' + (typeof message === 'string' ? message : message.text);
      return { messages: [{ id: 'reply-' + fixture.sent.length }] };
    }
    export async function sendSunshineForm() { return { messages: [{ id: 'form-1' }] }; }
  `],
  ['../src/services/escalation/intent/index.js', `export async function wantsHumanSupport() { return false; }`],
  ['../src/api/zendesk/client/index.js', `export async function createZendeskClient() { return {}; }`],
  ['../src/api/zendesk/customObjects/index.js', `
    export async function fetchEscalationCategories() { return { data: { custom_object_records: [] } }; }
  `],
  ['../src/api/sunshine/client/index.js', `export function createSunshineClient() { return {}; }`],
  ['../src/api/sunshine/conversations/index.js', `
    export async function passConversationControl() { return { status: 200 }; }
    export async function fetchSunshineConversation(client, id) {
      return { data: { conversation: { id, activeSwitchboardIntegration: globalThis.orderFlowFixture.owner } } };
    }
  `],
  ['../src/services/businessHours/index.js', `
    export async function isWithinBusinessHours() { return { withinHours: true, verified: true }; }
    export async function getBusinessHoursReply() { return 'Our support hours are available.'; }
  `]
].map(([path, source]) => [new URL(path, import.meta.url).href, source]));
const hooks = registerHooks({ load(url, context, nextLoad) {
  return modules.has(url) ? { format: 'module', shortCircuit: true, source: modules.get(url) } : nextLoad(url, context);
} });
const { processMessageEvent } = await import('../src/services/messaging/dispatch/index.js');
const { refreshOrderFeed } = await import('../src/services/orders/index.js');
await refreshOrderFeed({ fetchFeed: async () => 'PO,Tracking,Carrier\n12345678,1Z999AA10123456784,UPSN\n' +
  '3410,9334610579500004316136,USPS\n422307966-A,553774182295,FDEG\n17-15500-13887,553381362819,FDEG\n' });
test.after(() => { hooks.deregister(); delete globalThis.orderFlowFixture; delete process.env.ORDER_FEED_URL; });

let sequence = 0;
async function turn(text) {
  sequence += 1;
  fixture.beforeTurn = fixture.history;
  fixture.history += `\nUser: ${text}`;
  await processMessageEvent({ id: `event-${sequence}`, createdAt: new Date().toISOString(), payload: {
    conversation: { id: 'order-case', brandId: 'test-brand', activeSwitchboardIntegration: fixture.owner },
    message: { id: `message-${sequence}`, author: { type: 'user', userId: 'test-customer' }, content: { type: 'text', text } }
  } });
  return fixture.sent.at(-1);
}

test('a customer asks where an order is, supplies the number and receives tracking buttons without a generated answer', async () => {
  const ask = await turn('Hi, where is my order?');
  assert.equal(ask.text, customerMessages.orderNumberRequest);
  assert.equal(fixture.caseState.order.awaiting, true);

  const found = await turn('12345678');
  assert.match(found.text, /Tracking for order 12345678/);
  assert.match(found.text, /1Z999AA10123456784/);
  assert.deepEqual(found.trackingLinks, [{ text: 'Track UPS …6784', uri: 'https://www.ups.com/track?tracknum=1Z999AA10123456784' }]);
  assert.equal(fixture.caseState.order.lookups, 1);
  assert.equal(fixture.handoff, null);

  // An order missing from the feed keeps the explanation and invites our support team.
  const missing = await turn('what about order #99990000');
  assert.match(missing.text, /couldn't find tracking for order \*\*99990000\*\*/);
  assert.match(missing.text, /reply “yes”/);
  assert.equal(fixture.handoff.status, 'offer_pending');
  assert.equal(fixture.answerCalls, 0);
});

test('the reported chat: "know about my order", a bare PO, then a pasted tracking number', async () => {
  fixture.caseState = {};
  fixture.handoff = null;
  const ask = await turn('i want to know about my order');
  assert.equal(ask.text, customerMessages.orderNumberRequest);

  const byOrder = await turn('3410');
  assert.match(byOrder.text, /Tracking for order 3410/);
  assert.match(byOrder.trackingLinks[0].uri, /^https:\/\/tools\.usps\.com\/go\/TrackConfirmAction\?tLabels=9334610579500004316136$/);

  const byTracking = await turn('9334610579500004316136');
  assert.match(byTracking.text, /Tracking for order 3410/);
  assert.equal(fixture.answerCalls, 0);
});

test('the reported correction chat: every corrected tracking number is looked up, none reaches the product fallback', async () => {
  fixture.caseState = {};
  fixture.handoff = null;
  const calls = fixture.answerCalls;
  assert.equal((await turn('i want to check my order')).text, customerMessages.orderNumberRequest);
  assert.match((await turn('553774182295')).text, /Tracking for order 422307966-A/);
  for (const text of ['i am very sorry its - 553381362819', 'tracking ids is this - 553381362819',
    'but that is not my order i give you wrong, this is right tracking id - 553381362819']) {
    const reply = await turn(text);
    assert.match(reply.text, /Tracking for order 17-15500-13887/, text);
    assert.match(reply.trackingLinks[0].uri, /^https:\/\/www\.fedex\.com\/fedextrack\/\?trknbr=553381362819$/);
  }
  assert.equal(fixture.answerCalls, calls);
});

test('when the generated answer asks for the order number, the next bare number is still looked up', async () => {
  fixture.caseState = {};
  fixture.handoff = null;
  fixture.nextAnswer = 'I can help with that. What is your order number?';
  const generated = await turn('can you help me with something I bought');
  assert.equal(generated.text, fixture.nextAnswer);
  assert.equal(fixture.caseState.order.awaiting, true);
  fixture.nextAnswer = '';
  const found = await turn('3410');
  assert.match(found.text, /Tracking for order 3410/);
});
