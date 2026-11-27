import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

let simulationUrl;
try {
  const candidate = new URL(process.env.SUNSHINE_SIM_BASE_URL);
  if (['http:', 'https:'].includes(candidate.protocol) && ['127.0.0.1', 'localhost'].includes(candidate.hostname)) {
    simulationUrl = `${candidate.origin}${candidate.pathname.replace(/\/$/, '')}`;
  }
} catch {
  // Transport verification runs only against an explicitly configured local mock.
}

test('agent invitation and confirmation use distinct Sunshine HTTP messages', { skip: !simulationUrl }, async t => {
  const environment = {
    SUNSHINE_APP_ID: 'simulation-app',
    SUNSHINE_SIM_BASE_URL: simulationUrl,
    CATEGORY_OBJECT_NAME: 'simulation_categories',
    SUPPORT_BRANDS_JSON: JSON.stringify([
      { key: 'simulation-live', displayName: 'Simulation Live', widgetIds: ['simulation-live'], supportMode: 'live' },
      { key: 'simulation-follow-up', displayName: 'Simulation Follow-up', widgetIds: ['simulation-follow-up'], supportMode: 'follow_up' }
    ])
  };
  const previousEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  const fixture = { state: null, categoryReads: 0 };
  globalThis.handoffOfferHttpFixture = fixture;
  const mockSources = new Map([
    ['../src/models/handoff/index.js', `
      export async function loadHandoff() {
        return structuredClone(globalThis.handoffOfferHttpFixture.state);
      }
      export async function saveHandoff(previous, next) {
        const fixture = globalThis.handoffOfferHttpFixture;
        if ((previous?.revision || 0) !== (fixture.state?.revision || 0)) throw new Error('Stale handoff revision');
        const saved = { ...next, revision: (previous?.revision || 0) + 1 };
        fixture.state = structuredClone(saved);
        return saved;
      }
    `],
    ['../src/api/sunshine/client/index.js', `
      import axios from 'axios';
      export function createSunshineClient() {
        return axios.create({
          baseURL: process.env.SUNSHINE_SIM_BASE_URL,
          maxRedirects: 0,
          auth: { username: 'simulation', password: 'simulation' }
        });
      }
    `],
    ['../src/services/escalation/intent/index.js', `
      export async function wantsHumanSupport() { return false; }
    `],
    ['../src/api/zendesk/client/index.js', `
      export async function createZendeskClient() { return {}; }
    `],
    ['../src/api/zendesk/customObjects/index.js', `
      export async function fetchEscalationCategories() {
        globalThis.handoffOfferHttpFixture.categoryReads += 1;
        return { data: { custom_object_records: [{ name: 'Warranty review', custom_object_fields: { group_id: '731042' } }] } };
      }
    `],
    ['../src/services/businessHours/index.js', `
      export async function isWithinBusinessHours() { return { withinHours: true, verified: true }; }
    `]
  ].map(([relative, source]) => [new URL(relative, import.meta.url).href, source]));
  const hooks = registerHooks({ load(url, context, nextLoad) {
    return mockSources.has(url)
      ? { format: 'module', shortCircuit: true, source: mockSources.get(url) }
      : nextLoad(url, context);
  } });
  t.after(() => {
    hooks.deregister();
    delete globalThis.handoffOfferHttpFixture;
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  // Keep the production state machine, form helpers, Axios request path and
  // quick-reply serialization intact; only provider dependencies are replaced.
  const { prepareHandoffReply, confirmHandoffReply, handleHandoffEvent } = await import('../src/services/escalation/index.js');
  const { sendSunshineMessage } = await import('../src/services/messaging/messages/index.js');
  const { customerMessages } = await import('../src/lib/message/index.js');
  let sequence = 0;
  function customerEvent(brandId, text) {
    const id = ++sequence;
    return {
      id: `handoff-http-event-${id}`,
      createdAt: new Date(Date.now() + id).toISOString(),
      payload: {
        conversation: { id: 'handoff-http-conversation', brandId, activeSwitchboardIntegration: 'simulation-bot' },
        message: {
          id: `handoff-http-message-${id}`,
          author: { type: 'user', userId: 'handoff-http-user' },
          content: { type: 'text', text }
        }
      }
    };
  }
  async function accepted() {
    const response = await fetch(`${simulationUrl}/__accepted`);
    assert.equal(response.status, 200);
    return response.json();
  }

  for (const mode of ['live', 'follow_up']) {
    await t.test(`${mode}: plain invitation precedes buttons, and repeated agreement cannot open intake`, async () => {
      const reset = await fetch(`${simulationUrl}/__reset`, { method: 'POST' });
      assert.equal(reset.status, 200);
      fixture.state = null;
      fixture.categoryReads = 0;
      const brandId = mode === 'live' ? 'simulation-live' : 'simulation-follow-up';
      const invitation = mode === 'live' ? customerMessages.agentSuggestion : customerMessages.followUpAgentSuggestion;
      const confirmation = mode === 'live' ? customerMessages.agentOffer : customerMessages.followUpAgentOffer;
      const buttons = mode === 'live' ? customerMessages.confirmationButtons : customerMessages.followUpConfirmationButtons;
      const event = customerEvent(brandId, 'The documented checks did not solve my problem.');
      event._handoff = null;
      const guidance = 'Keep the heater switched off while the replacement remote is reviewed.';
      const result = { status: 'answered', reply: guidance, pendingQuestion: null, offerAgent: true };
      const message = await prepareHandoffReply(event, result);
      assert.equal(fixture.state.status, 'offer_sending');
      assert.equal(fixture.state.data.offerStage, 'invitation');
      const response = await sendSunshineMessage(event.payload.conversation.id, message);
      await confirmHandoffReply(event, response);

      const firstDelivery = await accepted();
      assert.equal(firstDelivery.length, 1);
      assert.equal(firstDelivery[0].content.type, 'text');
      assert.equal(firstDelivery[0].content.markdownText, `${guidance}\n\n${invitation}`);
      assert.equal(firstDelivery[0].content.actions, undefined);
      assert.equal(fixture.state.status, 'offer_pending');
      assert.equal(fixture.state.offerMessageId, firstDelivery[0].id);
      assert.equal(fixture.state.data.supportPolicy.mode, mode);

      const agreement = customerEvent(brandId, 'yes');
      assert.equal(await handleHandoffEvent(agreement), true);
      const secondDelivery = await accepted();
      assert.equal(secondDelivery.length, 2);
      assert.equal(secondDelivery[1].content.type, 'text');
      assert.equal(secondDelivery[1].content.markdownText, confirmation);
      assert.deepEqual(secondDelivery[1].content.actions, buttons.map(text => ({
        type: 'reply', text, payload: text.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
      })));
      assert.equal(secondDelivery[1].content.actions.length, 2);
      assert.equal(fixture.state.status, 'offer_pending');
      assert.equal(fixture.state.data.offerStage, 'confirmation');
      assert.equal(fixture.state.offerMessageId, secondDelivery[1].id);
      assert.equal(fixture.state.formMessageId, null);
      assert.equal(fixture.categoryReads, 0, 'Intake must wait for a separate confirmation after the buttons');

      const revision = fixture.state.revision;
      assert.equal(await handleHandoffEvent(structuredClone(agreement)), true);
      assert.deepEqual(await accepted(), secondDelivery, 'Webhook replay must not send a second confirmation');
      assert.equal(fixture.state.revision, revision);
      assert.equal(fixture.state.data.offerStage, 'confirmation');
      assert.equal(fixture.state.formMessageId, null);
      assert.equal(fixture.categoryReads, 0, 'Replayed agreement must not count as confirmation');
    });
  }

  await t.test('a validated warranty form sends the configured support group in the passControl request', async () => {
    assert.equal((await fetch(`${simulationUrl}/__reset`, { method: 'POST' })).status, 200);
    fixture.state = {
      conversationId: 'handoff-http-conversation', webUserId: 'handoff-http-user', attemptId: 'simulation-handoff',
      revision: 1, status: 'offer_pending', data: { offerStage: 'confirmation' }
    };
    assert.equal(await handleHandoffEvent(customerEvent('simulation-live', customerMessages.confirmationButtons[0])), true);
    assert.equal(fixture.state.status, 'form_pending');
    assert.ok((await accepted()).some(delivered => delivered.id === fixture.state.formMessageId && delivered.content.type === 'form'));
    const submission = customerEvent('simulation-live', '');
    submission.payload.message.quotedMessage = { message: { id: fixture.state.formMessageId } };
    submission.payload.message.content = { type: 'formResponse', fields: [
      { name: 'name', text: 'Synthetic Customer' },
      { name: 'email', email: 'customer@example.test' },
      { name: 'category', select: [{ name: 'warranty_review' }] },
      { name: 'description', text: 'Synthetic warranty review' }
    ] };
    assert.equal(await handleHandoffEvent(submission), true);
    assert.equal(fixture.state.status, 'transferred');
    assert.equal((await accepted()).at(-1).content.markdownText, customerMessages.handoff);
    assert.equal(await handleHandoffEvent(structuredClone(submission)), true);
    const [transfer, extra] = await (await fetch(`${simulationUrl}/__transfers`)).json();
    assert.equal(extra, undefined);
    assert.equal(transfer.body.switchboardIntegration, 'zd-agentWorkspace');
    assert.equal(transfer.body.metadata['dataCapture.systemField.group_id'], '731042');
    assert.equal(transfer.body.metadata['dataCapture.systemField.groupId'], undefined);
  });
});
