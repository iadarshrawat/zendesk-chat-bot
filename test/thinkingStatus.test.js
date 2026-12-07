import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createThinkingStatus } from '../src/services/messaging/thinkingStatus/index.js';
import {
  isThinkingStatusMessage,
  isThinkingStatusText,
  thinkingStatusDelayMs,
  thinkingStatusEligible,
  thinkingStatusHidesComposer,
  thinkingStatusText
} from '../src/common/messaging/thinking/index.js';
import { normalizeConversationEvents } from '../src/services/monitoring/sessions/index.js';
import { customerMessages } from '../src/lib/message/index.js';

const customer = (text, source = 'web') => ({ id: 'm1', author: { type: 'user' }, content: { type: 'text', text }, source: { type: source } });
const noResponse = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const rejected = status => Object.assign(new Error('rejected'), { response: { status } });

function fakeTransport({ postDelayMs = 0, statusError = null, releaseError = null, latest = null, latestError = null } = {}) {
  const log = [];
  return {
    log,
    available: () => true,
    async post(conversationId, payload) {
      const blocking = payload.metadata.bot_status === 'thinking';
      log.push({ kind: blocking ? 'status:start' : 'release:start', payload });
      if (postDelayMs) await sleep(postDelayMs);
      if (blocking && statusError) throw statusError;
      if (!blocking && releaseError) throw releaseError;
      log.push({ kind: blocking ? 'status:done' : 'release:done', payload });
      return { messages: [{ id: blocking ? 'status-1' : 'release-1' }] };
    },
    async latest() {
      if (latestError) throw latestError;
      return latest;
    },
    async typing() {
      log.push({ kind: 'typing' });
    }
  };
}

// Most cases below exercise the optional composer-hiding mode; the default is covered separately.
function status(transport, extra = {}) {
  return createThinkingStatus({
    conversationId: 'c1', brandId: null, message: customer('how do I clean the filter?'), sentAt: Date.now(),
    enabled: true, hideComposer: true, delayMs: 30, transport, ...extra
  });
}
const kinds = transport => transport.log.map(entry => entry.kind);

test('a fast reply sends no status and leaves the composer alone', async () => {
  const transport = fakeTransport();
  const thinking = status(transport);
  await thinking.settle();
  await sleep(60);
  assert.deepEqual(transport.log, []);
  assert.equal(thinking.state(), 'cancelled');
});

test('a slow reply gets exactly one status that hides the composer, and typing continues', async () => {
  const transport = fakeTransport();
  const thinking = status(transport, { describe: () => customerMessages.thinkingDocument });
  await sleep(70);
  await thinking.settle();
  assert.deepEqual(kinds(transport), ['status:start', 'status:done', 'typing']);
  const { payload } = transport.log[0];
  assert.equal(payload.content.blockChatInput, true);
  assert.equal(payload.content.text, customerMessages.thinkingDocument);
  assert.equal(payload.metadata.bot_status, 'thinking');
  assert.equal(thinking.state(), 'shown');
  assert.equal(await thinking.afterReply(), false);
  assert.equal(transport.log.length, 3);
});

test('by default the status keeps the text box visible, so nothing ever needs releasing', async () => {
  assert.equal(thinkingStatusHidesComposer(), false);
  const transport = fakeTransport({ latest: { id: 'status-1', author: { type: 'business' } }, statusError: null });
  const thinking = status(transport, { hideComposer: undefined });
  await sleep(60);
  await thinking.settle();
  const { payload } = transport.log[0];
  assert.equal(payload.content.blockChatInput, undefined);
  assert.equal(payload.content.text, customerMessages.thinkingDefault);
  assert.equal(payload.metadata.bot_status, 'thinking');
  assert.equal(await thinking.release(), false);
  assert.equal(await thinking.afterReply(), false);
  assert.ok(!kinds(transport).includes('release:start'));
});

test('a status still on its way lands before the reply is sent', async () => {
  const transport = fakeTransport({ postDelayMs: 80 });
  const thinking = status(transport);
  await sleep(45);
  assert.deepEqual(kinds(transport), ['status:start']);
  await thinking.settle();
  // settle() returns only after the status POST completed, so the reply cannot overtake it.
  assert.ok(kinds(transport).includes('status:done'));
});

test('the delay counts from when the customer wrote, not from when processing began', async () => {
  const transport = fakeTransport();
  const thinking = status(transport, { sentAt: Date.now() - 1000, delayMs: 1000 });
  await sleep(15);
  await thinking.settle();
  assert.equal(kinds(transport)[0], 'status:start');
});

test('disabled, third-party channels and form submissions never get a status', async () => {
  for (const extra of [
    { enabled: false },
    { message: customer('where is my order', 'whatsapp') },
    { message: { id: 'f1', author: { type: 'user' }, content: { type: 'formResponse', fields: [] } } }
  ]) {
    const transport = fakeTransport();
    const thinking = status(transport, extra);
    await sleep(50);
    await thinking.settle();
    assert.deepEqual(transport.log, [], JSON.stringify(extra));
  }
  assert.equal(thinkingStatusEligible(customer('hi', 'ios')), true);
});

test('a failed reply releases the composer only when our status is still the latest message', async () => {
  // Status is still the latest message: post a plain message so the customer can type again.
  let transport = fakeTransport({ latest: { id: 'status-1', author: { type: 'business' } } });
  let thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.release(), true);
  const release = transport.log.find(entry => entry.kind === 'release:done').payload;
  assert.equal(release.content.blockChatInput, undefined);
  assert.equal(release.content.text, customerMessages.thinkingRelease);
  assert.equal(release.metadata.bot_status, 'release');

  // The reply (or a customer message) is already the latest: nothing to release.
  for (const latest of [{ id: 'reply-1', author: { type: 'business' }, content: { text: 'Here is how to clean it.' } },
    { id: 'u2', author: { type: 'user' }, content: { text: 'hello?' } }]) {
    transport = fakeTransport({ latest });
    thinking = status(transport);
    await sleep(60);
    assert.equal(await thinking.release(), false);
    assert.ok(!kinds(transport).includes('release:start'));
  }

  // The conversation cannot be read: a visible status must not keep the composer hidden.
  transport = fakeTransport({ latestError: noResponse() });
  thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.release(), true);

  // The status was rejected outright, so nothing was hidden.
  transport = fakeTransport({ statusError: rejected(400) });
  thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.release(), false);
  assert.equal(thinking.state(), 'failed');

  // A failed release is logged, never thrown into the turn's own error handling.
  transport = fakeTransport({ latest: { id: 'status-1' }, releaseError: noResponse() });
  thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.release(), false);
});

test('a status whose send timed out is cleared if it landed after the reply', async () => {
  const statusLine = { id: 'x', author: { type: 'business' }, content: { text: customerMessages.thinkingDefault }, metadata: { bot_status: 'thinking' } };
  let transport = fakeTransport({ statusError: noResponse(), latest: statusLine });
  let thinking = status(transport);
  await sleep(60);
  await thinking.settle();
  assert.equal(thinking.state(), 'uncertain');
  assert.equal(await thinking.afterReply(), true);

  transport = fakeTransport({ statusError: noResponse(), latest: { id: 'reply', author: { type: 'business' }, content: { text: 'Answer' } } });
  thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.afterReply(), false);

  // Unknown state after a successful reply: do not add a confusing extra message.
  transport = fakeTransport({ statusError: noResponse(), latestError: noResponse() });
  thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.afterReply(), false);
  // A release message is never mistaken for a status that still blocks the composer.
  transport = fakeTransport({ statusError: noResponse(), latest: { id: 'r', author: { type: 'business' }, content: { text: customerMessages.thinkingRelease } } });
  thinking = status(transport);
  await sleep(60);
  assert.equal(await thinking.afterReply(), false);
});

test('status wording, settings, and status lines are kept out of history and quality transcripts', () => {
  assert.equal(thinkingStatusText({ hasAttachment: true }), customerMessages.thinkingFile);
  assert.equal(thinkingStatusText({ text: 'send me the manual for CZ230ER' }), customerMessages.thinkingDocument);
  assert.equal(thinkingStatusText({ text: 'my heater is not heating' }), customerMessages.thinkingDefault);
  process.env.BOT_THINKING_STATUS_DELAY_MS = '50';
  assert.equal(thinkingStatusDelayMs(), 500);
  delete process.env.BOT_THINKING_STATUS_DELAY_MS;

  assert.equal(isThinkingStatusMessage({ author: { type: 'business' }, metadata: { bot_status: 'thinking' }, content: { text: 'x' } }), true);
  assert.equal(isThinkingStatusMessage({ author: { type: 'business' }, content: { text: customerMessages.thinkingDefault } }), true);
  assert.equal(isThinkingStatusMessage({ author: { type: 'user' }, content: { text: customerMessages.thinkingDefault } }), false);
  assert.equal(isThinkingStatusText(customerMessages.thinkingRelease), true);

  const at = Date.parse('2026-12-07T10:00:00Z');
  const event = (offset, type, text) => ({ id: `e${offset}`, type: 'Messaging::ConversationMessage',
    created_at: new Date(at + offset * 1000).toISOString(), author: { type }, content: { text } });
  const transcript = normalizeConversationEvents([
    event(1, 'business', customerMessages.thinkingDefault),
    event(2, 'business', 'Clean the filter every two weeks.')
  ], 'requester');
  assert.deepEqual(transcript.map(message => message.text), ['Clean the filter every two weeks.']);
});
