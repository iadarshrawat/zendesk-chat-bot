import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const baseUrl = process.env.SUNSHINE_SIM_BASE_URL;
test('production delivery over Axios HTTP with delayed acknowledgements', { skip: !baseUrl }, async t => {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname));
  process.env.SUNSHINE_APP_ID = 'simulation-app';
  process.env.BOT_SEND_TIMEOUT_MS = '10000';
  process.env.BOT_DELIVERY_RESERVE_MS = '12000';
  const fixture = { scenario: 'success', stateSaves: 0, confirmations: 0 };
  globalThis.deliveryHttpFixture = fixture;
  const modules = new Map([
    ['../src/api/sunshine/client/index.js', `
      import axios from 'axios';
      export function createSunshineClient() {
        return axios.create({ baseURL: process.env.SUNSHINE_SIM_BASE_URL,
          auth: { username: 'simulation', password: 'simulation' },
          headers: { 'x-test-sunshine-case': globalThis.deliveryHttpFixture.scenario } });
      }
    `],
    ['../src/services/rag/replies/index.js', `
      export function getBrandFromWidgetId() { return 'Mr Brand'; }
      export async function generateReplyWithClaude() {
        return { status: 'answered', reply: 'A verified product answer.', offerAgent: false,
          plan: { filters: {}, documentRequest: 'none' }, diagnostics: { elapsedMs: 1, answerCalls: 1 } };
      }
    `],
    ['../src/models/conversationState/index.js', `
      export async function loadConversationState() { return {}; }
      export async function saveConversationState() { globalThis.deliveryHttpFixture.stateSaves += 1; }
    `],
    ['../src/services/escalation/index.js', `
      export async function prepareHandoffReply(event, result) { return { text: result.reply }; }
      export async function confirmHandoffReply() {
        globalThis.deliveryHttpFixture.confirmations += 1;
        if (globalThis.deliveryHttpFixture.scenario === 'confirmation-failure') throw new Error('Synthetic SQL confirmation failure');
      }
    `]
  ].map(([relative, source]) => [new URL(relative, import.meta.url).href, source]));
  const hooks = registerHooks({ load(url, context, nextLoad) {
    return modules.has(url) ? { format: 'module', shortCircuit: true, source: modules.get(url) } : nextLoad(url, context);
  } });
  const { processCustomerMessage } = await import('../src/services/messaging/events/index.js');
  const { sendSunshineMessage } = await import('../src/services/messaging/messages/index.js');
  const { RAG_CONFIG } = await import('../src/config/rag/index.js');
  const { createInMemoryInbox } = await import('../src/models/inbox/index.js');
  t.after(() => { hooks.deregister(); delete globalThis.deliveryHttpFixture; });
  async function reset(scenario) {
    await fetch(`${baseUrl}/__reset`, { method: 'POST' });
    fixture.scenario = scenario;
    fixture.confirmations = 0;
    fixture.stateSaves = 0;
  }
  async function accepted() { return (await fetch(`${baseUrl}/__accepted`)).json(); }
  function event() {
    return { id: 'event-simulation', type: 'conversation:message', _receivedAt: Date.now(), payload: {
      conversation: { id: 'conversation-simulation', brandId: 'simulation-brand' },
      message: { id: 'message-simulation', author: { type: 'user', userId: 'user-simulation' },
        content: { type: 'text', text: 'Tell me about the product.' } }
    } };
  }
  await t.test('an acknowledgement slower than the old three-second cap succeeds once', async () => {
    await reset('slow-success');
    assert.equal(RAG_CONFIG.conversation.sendTimeoutMs, 10000);
    assert.ok(RAG_CONFIG.conversation.deliveryReserveMs >= 12000);
    await processCustomerMessage(event(), 'conversation-simulation', null);
    const messages = await accepted();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].content.markdownText, 'A verified product answer.');
    assert.equal(fixture.confirmations, 1);
    assert.equal(fixture.stateSaves, 1);
  });
  await t.test('an accepted POST with a lost acknowledgement is quarantined without a second send', async () => {
    await reset('ambiguous-timeout');
    const previous = RAG_CONFIG.conversation.sendTimeoutMs;
    RAG_CONFIG.conversation.sendTimeoutMs = 100;
    const inbox = createInMemoryInbox();
    await inbox.enqueueEvents([event()], 'simulation-app');
    const job = await inbox.claimNext('worker');
    try {
      let failure;
      try { await processCustomerMessage(job.payload, 'conversation-simulation', null); }
      catch (error) { failure = error; }
      assert.equal(failure?.code, 'SUNSHINE_SEND_TIMEOUT');
      assert.equal(failure?.timeoutStage, 'sunshine.message_send');
      assert.equal(failure?.deliveryUncertain, true);
      assert.equal(await inbox.finishJob(job, 'worker', failure), 'delivery_uncertain');
      assert.equal(await inbox.claimNext('worker'), null);
      assert.equal((await accepted()).length, 1);
      assert.equal(fixture.stateSaves, 0);
    } finally { RAG_CONFIG.conversation.sendTimeoutMs = previous; }
  });
  await t.test('a state-confirmation failure after successful delivery also prevents replay', async () => {
    await reset('confirmation-failure');
    const inbox = createInMemoryInbox();
    await inbox.enqueueEvents([event()], 'simulation-app');
    const job = await inbox.claimNext('worker');
    let failure;
    try { await processCustomerMessage(job.payload, 'conversation-simulation', null); }
    catch (error) { failure = error; }
    assert.equal(failure?.deliveryUncertain, true);
    assert.equal((await accepted()).length, 1);
    assert.equal(await inbox.finishJob(job, 'worker', failure), 'delivery_uncertain');
    assert.equal(await inbox.claimNext('worker'), null);
  });
  await t.test('an exhausted send deadline before POST is not reported as uncertain delivery', async () => {
    await reset('success');
    await assert.rejects(sendSunshineMessage('conversation-simulation', 'Test', { timeoutMs: 0 }), error => {
      assert.equal(error.code, 'SUNSHINE_SEND_TIMEOUT');
      assert.equal(error.deliveryUncertain, false);
      return true;
    });
    assert.equal((await accepted()).length, 0);
  });
  await t.test('essential information and official link buttons survive the real HTTP transport', async () => {
    await reset('success');
    await sendSunshineMessage('conversation-simulation', {brand:'Mr Brand',
      text:'Keep your receipt for review. [Official help](https://support.mrbrands.com/hc/en-us). [Unofficial site](https://retailer.example.test/claim)'});
    const [message]=await accepted();
    assert.equal(message.content.markdownText,'Keep your receipt for review. Official help. Unofficial site');
    assert.ok(!message.content.markdownText.includes('retailer.example.test'));
    assert.deepEqual(message.content.actions,[{type:'link',text:'Official help',uri:'https://support.mrbrands.com/hc/en-us'}]);
  });
});
