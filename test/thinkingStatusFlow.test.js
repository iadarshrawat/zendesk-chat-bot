import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
process.env.BOT_SUPPORT_MODE = 'live';
process.env.BOT_THINKING_STATUS = 'true';
process.env.BOT_THINKING_STATUS_DELAY_MS = '500';
process.env.BOT_THINKING_STATUS_HIDE_COMPOSER = 'true';
process.env.SUNSHINE_APP_ID ||= 'test-app';
import { customerMessages } from '../src/lib/message/index.js';

// The production dispatcher and customer processor with real status timing.
// Only Sunshine, SQL and the answer model are replaced.
const fixture = { caseState: {}, handoff: null, history: '', sequence: 0, statusPosts: [], replies: [], typing: 0,
  generationMs: 0, failReply: false, latest: null };
globalThis.thinkingFlowFixture = fixture;
const modules = new Map([
  ['../src/services/rag/replies/index.js', `
    export function getBrandFromWidgetId() { return 'Mr Brand'; }
    export async function generateReplyWithClaude() {
      await new Promise(resolve => setTimeout(resolve, globalThis.thinkingFlowFixture.generationMs));
      return { status: 'answered', reply: 'Rinse the filter and let it dry.', sourceLabels: [], informationNeeded: 'none', offerAgent: false };
    }
  `],
  ['../src/models/conversationState/index.js', `
    export async function loadConversationState() { return structuredClone(globalThis.thinkingFlowFixture.caseState); }
    export async function saveConversationState(id, state) { globalThis.thinkingFlowFixture.caseState = structuredClone(state); }
  `],
  ['../src/models/handoff/index.js', `
    export async function loadHandoff() { return structuredClone(globalThis.thinkingFlowFixture.handoff); }
    export async function saveHandoff(previous, next) {
      const state = { ...next, revision: (previous?.revision || 0) + 1 };
      globalThis.thinkingFlowFixture.handoff = structuredClone(state);
      return state;
    }
  `],
  ['../src/services/messaging/messages/index.js', `
    export async function getConversationHistory() { return globalThis.thinkingFlowFixture.history; }
    export async function sendTypingIndicator() {}
    export async function sendSunshineMessage(id, message) {
      const fixture = globalThis.thinkingFlowFixture;
      if (fixture.failReply) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', deliveryUncertain: false });
      fixture.replies.push({ message, at: ++fixture.sequence });
      fixture.latest = { id: 'reply-' + fixture.sequence, author: { type: 'business' }, content: { text: message.text } };
      return { messages: [{ id: 'reply-' + fixture.sequence }] };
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
    export async function postConversationMessage(client, id, payload) {
      const fixture = globalThis.thinkingFlowFixture;
      const messageId = 'status-' + (fixture.statusPosts.length + 1);
      fixture.statusPosts.push({ payload, at: ++fixture.sequence });
      fixture.latest = { id: messageId, author: { type: 'business' }, content: payload.content, metadata: payload.metadata };
      return { data: { messages: [{ id: messageId }] } };
    }
    export async function fetchConversationMessages() {
      return { data: { messages: [globalThis.thinkingFlowFixture.latest].filter(Boolean) } };
    }
    export async function postConversationActivity() { globalThis.thinkingFlowFixture.typing += 1; return { status: 200 }; }
    export async function passConversationControl() { return { status: 200 }; }
    export async function fetchSunshineConversation(client, id) {
      return { data: { conversation: { id, activeSwitchboardIntegration: 'test-bot' } } };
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
test.after(() => {
  hooks.deregister();
  delete globalThis.thinkingFlowFixture;
  for (const key of ['BOT_THINKING_STATUS', 'BOT_THINKING_STATUS_DELAY_MS', 'BOT_THINKING_STATUS_HIDE_COMPOSER']) delete process.env[key];
});

let count = 0;
function turn(text, { waitedMs = 0 } = {}) {
  count += 1;
  // waitedMs: how long ago the customer wrote (queue and burst wait before processing began).
  return processMessageEvent({ id: `event-${count}`, createdAt: new Date().toISOString(), _receivedAt: Date.now(), _queueDelayMs: waitedMs,
    payload: {
      conversation: { id: 'thinking-case', brandId: 'test-brand', activeSwitchboardIntegration: 'test-bot' },
      message: { id: `message-${count}`, author: { type: 'user', userId: 'customer' }, content: { type: 'text', text }, source: { type: 'web' } }
    } });
}
function reset() {
  Object.assign(fixture, { caseState: {}, handoff: null, statusPosts: [], replies: [], typing: 0, failReply: false, latest: null });
}

test('a slow answer shows one status that hides the composer, and the answer follows it and restores the composer', async () => {
  reset();
  fixture.generationMs = 250;
  await turn('how do I clean the filter?', { waitedMs: 450 });
  assert.equal(fixture.statusPosts.length, 1);
  const statusPost = fixture.statusPosts[0];
  assert.equal(statusPost.payload.content.text, customerMessages.thinkingDefault);
  assert.equal(statusPost.payload.content.blockChatInput, true);
  assert.equal(fixture.replies.length, 1);
  assert.ok(statusPost.at < fixture.replies[0].at, 'the status is posted before the answer');
  assert.equal(fixture.replies[0].message.text, 'Rinse the filter and let it dry.');
  assert.equal(fixture.replies[0].message.blockChatInput, undefined);
  assert.equal(fixture.latest.id.startsWith('reply-'), true);
  assert.ok(fixture.typing >= 1, 'typing continues under the status');
});

test('by default the status leaves the text box visible and a failed answer adds no extra message', async () => {
  process.env.BOT_THINKING_STATUS_HIDE_COMPOSER = 'false';
  try {
    reset();
    fixture.generationMs = 250;
    await turn('how do I clean the filter?', { waitedMs: 450 });
    assert.equal(fixture.statusPosts.length, 1);
    assert.equal(fixture.statusPosts[0].payload.content.blockChatInput, undefined);
    assert.equal(fixture.statusPosts[0].payload.content.text, customerMessages.thinkingDefault);
    assert.ok(fixture.statusPosts[0].at < fixture.replies[0].at);

    reset();
    fixture.failReply = true;
    await assert.rejects(turn('how do I clean the filter?', { waitedMs: 450 }), /socket hang up/);
    assert.equal(fixture.statusPosts.length, 1, 'no release message is needed when nothing was hidden');
  } finally {
    process.env.BOT_THINKING_STATUS_HIDE_COMPOSER = 'true';
  }
});

test('a fast answer is sent alone without any status', async () => {
  reset();
  fixture.generationMs = 0;
  await turn('how do I clean the filter?');
  assert.equal(fixture.statusPosts.length, 0);
  assert.equal(fixture.replies.length, 1);
});

test('when the answer cannot be sent, the composer is released and the job still fails for retry', async () => {
  reset();
  fixture.generationMs = 250;
  fixture.failReply = true;
  await assert.rejects(turn('how do I clean the filter?', { waitedMs: 450 }), /socket hang up/);
  assert.equal(fixture.statusPosts.length, 2);
  const [statusPost, release] = fixture.statusPosts;
  assert.equal(statusPost.payload.content.blockChatInput, true);
  assert.equal(release.payload.content.blockChatInput, undefined);
  assert.equal(release.payload.content.text, customerMessages.thinkingRelease);
  assert.equal(fixture.replies.length, 0);
});
