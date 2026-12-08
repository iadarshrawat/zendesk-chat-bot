import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
process.env.BOT_SUPPORT_MODE = 'live';
process.env.CATEGORY_OBJECT_NAME = 'test-routing-categories';

// Exercise the real dispatcher and handoff state machine. Replace only external
// I/O and the subsequent knowledge processor; no messages or database writes occur.
const fixture = { state: null, sent: [], forms: 0, knowledge: [], humanRequested: false, transfers: [], owner: 'test-bot' };
globalThis.handoffRoutingFixture = fixture;
const mockSources = new Map([
  ['../src/models/handoff/index.js', `
    export async function loadHandoff() { return structuredClone(globalThis.handoffRoutingFixture.state); }
    export async function saveHandoff(previous, next) {
      const saved = { ...next, revision: (previous?.revision || 0) + 1 };
      globalThis.handoffRoutingFixture.state = structuredClone(saved);
      return saved;
    }
  `],
  ['../src/services/messaging/messages/index.js', `
    export async function sendSunshineMessage(id, message) {
      globalThis.handoffRoutingFixture.sent.push(message);
      return { messages: [{ id: 'delivered-offer' }] };
    }
    export async function sendSunshineForm() {
      globalThis.handoffRoutingFixture.forms += 1;
      return { messages: [{ id: 'delivered-form' }] };
    }
  `],
  ['../src/services/messaging/events/index.js', `
    export async function loadCustomerContext() {
      return ['Recent product conversation', structuredClone(globalThis.handoffRoutingFixture.caseState || {})];
    }
    export async function processCustomerMessage(event) {
      globalThis.handoffRoutingFixture.knowledge.push(event.payload.message.content.text);
    }
  `],
  ['../src/services/escalation/intent/index.js', `
    export async function wantsHumanSupport() {
      const fixture = globalThis.handoffRoutingFixture;
      fixture.classifierCalls += 1;
      if (fixture.classifierUnavailable) throw new Error('Synthetic classifier outage');
      return fixture.humanRequested;
    }
  `],
  ['../src/api/sunshine/client/index.js', `
    export function createSunshineClient() { return {}; }
  `],
  ['../src/api/sunshine/conversations/index.js', `
    export async function passConversationControl(client, conversationId, metadata) {
      const f = globalThis.handoffRoutingFixture;
      f.transfers.push({ conversationId, metadata });
      if (f.transferStatus >= 400 && f.transferStatus !== 408) {
        throw Object.assign(new Error('Synthetic transfer rejection'), { response: { status: f.transferStatus } });
      }
      if (f.transferStatus === 200) f.owner = 'agentWorkspace';
      return { status: f.transferStatus };
    }
    export async function fetchSunshineConversation(client, id) {
      return { data: { conversation: { id, activeSwitchboardIntegration: globalThis.handoffRoutingFixture.owner } } };
    }
  `],
  ['../src/api/zendesk/client/index.js', `
    export async function createZendeskClient() { return {}; }
  `],
  ['../src/api/zendesk/customObjects/index.js', `
    export async function fetchEscalationCategories() {
      return { data: { custom_object_records: structuredClone(globalThis.handoffRoutingFixture.categories) } };
    }
  `],
  ['../src/services/businessHours/index.js', `
    export async function isWithinBusinessHours() { return { withinHours: true, verified: true }; }
    export async function getBusinessHoursReply() { return 'Our support hours are available.'; }
  `]
].map(([relative, source]) => [new URL(relative, import.meta.url).href, source]));
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (mockSources.has(url)) return { format: 'module', shortCircuit: true, source: mockSources.get(url) };
    return nextLoad(url, context);
  }
});
const { processMessageEvent } = await import('../src/services/messaging/dispatch/index.js');
const { prepareHandoffReply, confirmHandoffReply } = await import('../src/services/escalation/index.js');
const { acceptsAgentOffer, acceptsAgentConnectionRequest, recommendsSupportContact, hasAgentOfferQuestion, withoutTrailingAgentOffer, agentOfferClarification } =
  await import('../src/common/messaging/handoff/index.js');
const { customerMessages } = await import('../src/lib/message/index.js');
test.after(() => {
  hooks.deregister();
  delete globalThis.handoffRoutingFixture;
});

test('attachment-only customer messages reach evidence processing instead of being swallowed by handoff routing', async () => {
  reset();
  const event=customerEvent('');
  event.payload.message.content={type:'image',mediaUrl:'https://media.smooch.io/synthetic-label.jpg'};
  await processMessageEvent(event);
  assert.equal(fixture.knowledge.length,1);
  assert.equal(fixture.sent.length,0);
});

function reset(status) {
  fixture.state = status ? {
    conversationId: 'test-conversation', webUserId: 'test-user', attemptId: 'test-attempt',
    status, revision: 1, formMessageId: 'old-form', data: {}
  } : null;
  fixture.sent = [];
  fixture.forms = 0;
  fixture.knowledge = [];
  fixture.humanRequested = false;
  fixture.classifierUnavailable = false;
  fixture.classifierCalls = 0;
  fixture.transfers = [];
  fixture.categories = [];
  fixture.transferStatus = 200;
  fixture.owner = 'test-bot';
  fixture.caseState = {};
}

let eventSequence = 0;
function customerEvent(text) {
  const sequence = ++eventSequence;
  return {
    id: `test-event-${sequence}`, createdAt: new Date().toISOString(),
    payload: {
      conversation: { id: 'test-conversation', brandId: 'test-brand', activeSwitchboardIntegration: 'test-bot' },
      message: { id: `test-message-${sequence}`, author: { type: 'user', userId: 'test-user' }, content: { type: 'text', text } }
    }
  };
}

// Agreeing to a delivered text invitation opens intake directly; the form is
// the final explicit step, so there is no second Yes/Cancel confirmation.
async function acceptSuggestion(text = 'yes') {
  const forms = fixture.forms;
  await processMessageEvent(customerEvent(text));
  assert.equal(fixture.forms, forms + 1, text);
  assert.equal(fixture.state.status, 'form_pending');
  assert.equal(fixture.transfers.length, 0);
}

for (const status of [null, 'cancelled', 'offer_pending', 'form_pending', 'form_sending']) {
  test(`product download requests reach knowledge handling with handoff state ${status || 'none'}`, async () => {
    for (const question of [
      'Can you show me the manual link for CZ6C?',
      'Where is the link for CZ6C?',
      'Where is the PDF download link?',
      'please give me that URL'
    ]) {
      reset(status);
      await processMessageEvent(customerEvent(question));
      assert.deepEqual(fixture.knowledge, [question]);
      assert.equal(fixture.forms, 0);
      assert.equal(fixture.sent.length, 0);
    }
  });
}

test('a generic link request without an active form does not start escalation', async () => {
  reset(null);
  await processMessageEvent(customerEvent('Where is the link?'));
  assert.equal(fixture.knowledge.length, 1);
  assert.equal(fixture.sent.length, 0);
});

test('actual pending-form help still reopens the intake form', async () => {
  reset('form_pending');
  await processMessageEvent(customerEvent('I cannot see the form, please show it again'));
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.knowledge.length, 0);
});

test('an explicit human request opens the intake form without extra consent questions', async () => {
  reset(null);
  fixture.humanRequested = true;
  await processMessageEvent(customerEvent('I want to speak to a human agent'));
  assert.ok(fixture.sent.every(message => !message?.quickReplies && message?.text !== customerMessages.agentSuggestion));
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.status, 'form_pending');
  assert.equal(fixture.knowledge.length, 0);
  assert.equal(fixture.transfers.length, 0);
});

test('short unambiguous human requests open intake even when the classifier is unavailable', async () => {
  for (const text of ['Agent', 'human', 'real person please', 'I need a human', 'Representative', 'connect me to an agent']) {
    reset(null);
    fixture.classifierUnavailable = true;
    await processMessageEvent(customerEvent(text));
    assert.equal(fixture.classifierCalls, 0, text);
    assert.equal(fixture.forms, 1, text);
    assert.equal(fixture.state.status, 'form_pending', text);
  }
  for (const text of ['cleaning agent for the filter', 'Is the agent available on weekends?', 'how many people can use it']) {
    reset(null);
    await processMessageEvent(customerEvent(text));
    assert.equal(fixture.forms, 0, text);
  }
});

const phoneGuidance = 'For this service request, call our customer support team at +1 (555) 010-0200.';
const portalGuidance = 'Submit the service request through the [support portal](https://support.example.test/requests/new).';

async function prepareAnswer(reply, extra = {}) {
  const event = customerEvent('I have tried the documented checks; what can I do next?');
  event._handoff = structuredClone(fixture.state);
  const result = { status: 'answered', reply, pendingQuestion: null, offerAgent: false, ...extra };
  const message = await prepareHandoffReply(event, result);
  return { event, result, message };
}

test('phone and portal recommendations retain useful guidance and await consent before intake', async () => {
  for (const guidance of [phoneGuidance, portalGuidance]) {
    reset(null);
    const { event, result, message } = await prepareAnswer(guidance);
    assert.ok(message.text.startsWith(guidance));
    assert.ok(message.text.includes('our support team here'));
    assert.equal(message.quickReplies, undefined);
    assert.equal(fixture.state.status, 'offer_sending');
    assert.equal(fixture.forms, 0);
    assert.equal(result.pendingQuestion, null);
    await confirmHandoffReply(event, { messages: [{ id: 'verified-contact-offer' }] });
    assert.equal(fixture.state.status, 'offer_pending');
    assert.equal(fixture.state.offerMessageId, 'verified-contact-offer');
    assert.equal(fixture.forms, 0);

    await acceptSuggestion('yes, please connect me with an agent');
    assert.equal(fixture.state.status, 'form_pending');
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.state.formMessageId, 'delivered-form');
    assert.equal(fixture.knowledge.length, 0);

    // Repeated confirmation reminds the customer of intake; it does not create
    // another form or transfer without a validated form submission.
    await processMessageEvent(customerEvent('yes'));
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.state.status, 'form_pending');
    assert.equal(fixture.sent.at(-1), customerMessages.formReminder);
  }
});

test('own request-form referrals are replaced by the chat offer even when the model forgot offerAgent', async () => {
  for (const referral of [
    'Reach out to Mr. Brands through our request form with proof of purchase.',
    'You can submit a request through the Mr Brand request form available on our website. Visit [www.mrbrands.com](http://www.mrbrands.com/) and look for the support or request form section. Have your proof of purchase ready when you submit.',
    'Our request form can be found on our website.'
  ]) {
    reset(null);
    const { event, message } = await prepareAnswer(`Your model is CZ225ER.\n\n${referral}`);
    assert.equal(message.text, `Your model is CZ225ER.\n\n${customerMessages.agentSuggestion}`);
    assert.equal(message.quickReplies, undefined);
    assert.equal(fixture.forms, 0);
    await confirmHandoffReply(event, { messages: [{ id: 'own-support-offer' }] });
    await processMessageEvent(customerEvent('from where i get request form ?'));
    assert.equal(fixture.state.status, 'offer_pending');
    assert.equal(fixture.state.data.offerStage, 'invitation');
    assert.equal(fixture.sent.at(-1).quickReplies, undefined);
    assert.equal(fixture.forms, 0);
    assert.equal(fixture.knowledge.length, 0);
    await acceptSuggestion();
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.state.status, 'form_pending');
    await processMessageEvent(customerEvent('I did not find the request form for CZ225ER'));
    assert.equal(fixture.forms, 2);
    assert.equal(fixture.state.status, 'form_pending');
  }
});

test('an active intake receives its backend reminder instead of an own-website detour', async () => {
  reset('form_pending');
  const { message } = await prepareAnswer('Please visit our website and submit our request form.');
  assert.equal(message.text, customerMessages.formReminder);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.state.status, 'form_pending');
});

test('pending offers accept natural short confirmations and the explicit agent button', async () => {
  for (const confirmation of ['Yes', 'yes please', 'sure, go ahead', 'haan', 'हाँ', 'ji', customerMessages.confirmationButtons[0]]) {
    reset('offer_pending');
    await processMessageEvent(customerEvent(confirmation));
    assert.equal(fixture.forms, 1, confirmation);
    assert.equal(fixture.state.status, 'form_pending');
  }
  assert.equal(acceptsAgentOffer('yes but first send the manual'), false);
  assert.equal(acceptsAgentOffer('yes, the fan is oscillating'), false);
});

test('a delivered agent offer takes precedence over a stale product-question marker on Yes', async () => {
  reset('offer_pending');
  fixture.state.data.productQuestionPending = true;
  fixture.state.offerMessageId = 'delivered-current-offer';
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.status, 'form_pending');
  assert.deepEqual(fixture.knowledge, []);
  assert.equal(fixture.transfers.length, 0);
});

test('an unconfirmed agent offer with a stale product marker is offered again before intake', async () => {
  reset('offer_sending');
  fixture.state.data.productQuestionPending = true;
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.state.status, 'offer_pending');
  assert.equal(fixture.sent.length, 1);
  assert.ok(fixture.sent[0].quickReplies.length > 0);
  assert.deepEqual(fixture.knowledge, []);
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.status, 'form_pending');
});

test('a confirmed contact offer runs intake and transfers once only after a valid submitted form', async () => {
  reset(null);
  fixture.categories = [
    { name: 'Invalid route', custom_object_fields: { group_id: 'not-a-group' } },
    { name: 'Warranty Review', custom_object_fields: { group_id: '731042' } }
  ];
  const { event } = await prepareAnswer(portalGuidance);
  await confirmHandoffReply(event, { messages: [{ id: 'delivered-contact-offer' }] });
  await acceptSuggestion();
  assert.equal(fixture.forms, 1);
  assert.deepEqual(fixture.state.data.categories, [{ name: 'warranty_review', label: 'Warranty Review', groupId: '731042' }]);
  assert.equal(fixture.transfers.length, 0);

  const invalid = customerEvent('');
  invalid.payload.message.content = { type: 'formResponse', fields: [] };
  invalid.payload.message.quotedMessage = { message: { id: fixture.state.formMessageId } };
  await processMessageEvent(invalid);
  assert.equal(fixture.transfers.length, 0);
  assert.equal(fixture.state.status, 'form_pending');
  assert.equal(fixture.sent.at(-1), customerMessages.formInvalid);

  const submission = customerEvent('');
  submission.payload.message.quotedMessage = { message: { id: fixture.state.formMessageId } };
  submission.payload.message.content = { type: 'formResponse', fields: [
    { name: 'name', text: 'Test Customer' },
    { name: 'email', email: 'customer@example.test' },
    { name: 'category', select: [{ name: fixture.state.data.categories[0].name }] },
    { name: 'description', text: 'The documented checks did not resolve the fan issue.' }
  ] };
  await processMessageEvent(submission);
  assert.equal(fixture.transfers.length, 1);
  assert.equal(fixture.transfers[0].conversationId, 'test-conversation');
  assert.equal(fixture.transfers[0].metadata['dataCapture.systemField.requester.email'], 'customer@example.test');
  assert.equal(fixture.transfers[0].metadata['dataCapture.systemField.group_id'], '731042');
  assert.equal(fixture.transfers[0].metadata['dataCapture.systemField.groupId'], undefined);
  assert.equal(fixture.state.status, 'transferred');
  assert.equal(fixture.state.data.formData, undefined);
  await processMessageEvent(submission);
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.transfers.length, 1);
});

test('declining the contact offer cancels it and a later bare yes does not start intake', async () => {
  reset(null);
  const { event } = await prepareAnswer(phoneGuidance);
  await confirmHandoffReply(event, { messages: [{ id: 'verified-offer' }] });
  await processMessageEvent(customerEvent('no thanks'));
  assert.equal(fixture.state.status, 'cancelled');
  assert.equal(fixture.forms, 0);
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 0);
  assert.deepEqual(fixture.knowledge, ['yes']);
});

test('bare confirmations without an agent offer stay in normal knowledge handling', async () => {
  reset(null);
  await processMessageEvent(customerEvent('yes please'));
  assert.equal(fixture.forms, 0);
  assert.deepEqual(fixture.knowledge, ['yes please']);
});

test('documents, ordinary support pages, negated contact and emergency directions do not create contact offers', async () => {
  for (const reply of [
    'Here is the [manual](https://support.example.test/manual.pdf).',
    'Visit this [product support page](https://support.example.test/products/fan) for the manual.',
    'Use the support portal to download the manual.',
    'You do not need to call customer support on that number for this step.',
    'For an urgent exposure, call poison control using the number on the safety sheet.',
    'The manual lists a customer support phone number.',
    'The customer support contact number is listed in the manual.'
  ]) {
    reset(null);
    assert.equal(recommendsSupportContact(reply), false, reply);
    const { message } = await prepareAnswer(reply);
    assert.equal(message.text, reply);
    assert.equal(message.quickReplies, undefined);
    assert.equal(fixture.state, null);
  }
  assert.equal(recommendsSupportContact('Aap support portal par service request submit kar sakte hain.'), true);
  assert.equal(recommendsSupportContact('सपोर्ट से इस फोन नंबर पर संपर्क करें: +1 555 010 0200।'), true);
});

test('a trailing generated offer is replaced without discarding the answer or contact route', async () => {
  reset(null);
  const { message } = await prepareAnswer(`${portalGuidance}\n\nWould you like me to connect you with an agent?`);
  assert.equal(message.text, `${portalGuidance}\n\n${customerMessages.agentSuggestion}`);
});

test('replacing a generated offer preserves immediate safety guidance in the same sentence', async () => {
  for (const [reply, guidance] of [
    ['Stop using the heater and unplug it; I can connect you with our support team.', 'Stop using the heater and unplug it.'],
    ['Unplug the smoking heater immediately, then I can connect you with our support team.', 'Unplug the smoking heater immediately.']
  ]) {
    reset(null);
    const { message } = await prepareAnswer(reply);
    assert.equal(message.text, `${guidance}\n\n${customerMessages.agentSuggestion}`);
    assert.equal(fixture.forms, 0);
  }
});

const conditionalConnectionOffers = [
  'If you need further assistance or would like us to help coordinate with Comfort Zone on your behalf, let us know and we can connect you with our support team.',
  "If you'd like us to help coordinate with Comfort Zone or explore other options on your behalf, we can connect you with our support team. Let us know how you'd like to proceed."
];

test('reported conditional connection offers invite first and open intake only after agreement', async () => {
  for (const legacyOffer of conditionalConnectionOffers) {
    reset(null);
    const guidance = 'Your corrected heater model is CZ225ER. Keep the product label available for support.';
    const { event, result, message } = await prepareAnswer(`${guidance}\n\n${legacyOffer}`);
    assert.equal(message.text, `${guidance}\n\n${customerMessages.agentSuggestion}`);
    assert.equal(result.pendingQuestion, null);
    assert.equal(fixture.state.status, 'offer_sending');
    assert.ok(!message.text.includes('coordinate with Comfort Zone'));
    assert.equal(fixture.forms, 0);
    await confirmHandoffReply(event, { messages: [{ id: 'legacy-connection-offer' }] });
    assert.equal(fixture.state.status, 'offer_pending');
    assert.equal(fixture.state.offerMessageId, 'legacy-connection-offer');

    await acceptSuggestion();
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.state.status, 'form_pending');
    assert.deepEqual(fixture.knowledge, []);
    assert.equal(fixture.transfers.length, 0);

    await processMessageEvent(customerEvent('yes'));
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.sent.at(-1), customerMessages.formReminder);
  }
});

test('declining a delivered conditional offer does not authorize a later bare Yes', async () => {
  reset(null);
  const { event } = await prepareAnswer(conditionalConnectionOffers[0]);
  await confirmHandoffReply(event, { messages: [{ id: 'declined-legacy-offer' }] });
  await processMessageEvent(customerEvent('no thanks'));
  assert.equal(fixture.state.status, 'cancelled');
  assert.equal(fixture.forms, 0);
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 0);
  assert.deepEqual(fixture.knowledge, ['yes']);
});

test('a pure generated agent offer mislabeled as clarification becomes backend consent', async () => {
  for (const legacyOffer of conditionalConnectionOffers) {
    reset(null);
    const { event, result, message } = await prepareAnswer(legacyOffer, {
      status: 'clarify', pendingQuestion: legacyOffer, informationNeeded: 'customer'
    });
    assert.equal(message.text, customerMessages.agentSuggestion);
    assert.equal(result.status, 'conversation');
    assert.equal(result.informationNeeded, 'none');
    assert.equal(result.pendingQuestion, null);
    assert.equal(fixture.forms, 0);
    assert.equal(fixture.state.status, 'offer_sending');
    await confirmHandoffReply(event, { messages: [{ id: 'normalized-consent-offer' }] });
    await acceptSuggestion();
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.state.status, 'form_pending');
    assert.deepEqual(fixture.knowledge, []);
  }
});

test('grounded guidance plus an agent offer does not become a customer detail question', async () => {
  reset(null);
  const guidance = 'Your corrected heater model is CZ225ER.';
  const reply = `${guidance}\n\n${conditionalConnectionOffers[0]}`;
  assert.deepEqual(agentOfferClarification(reply, reply), { reply: guidance, pendingQuestion: null });
  const { event, result, message } = await prepareAnswer(reply, {
    status: 'clarify', pendingQuestion: reply, informationNeeded: 'customer'
  });
  assert.equal(message.text, `${guidance}\n\n${customerMessages.agentSuggestion}`);
  assert.notEqual(result.status, 'clarify');
  assert.equal(result.pendingQuestion, null);
  assert.equal(fixture.state.status, 'offer_sending');
  await confirmHandoffReply(event, { messages: [{ id: 'guidance-with-consent' }] });
  await acceptSuggestion();
  assert.equal(fixture.forms, 1);
  assert.deepEqual(fixture.knowledge, []);
});

test('a real detail question is recovered when pending metadata contained the full reply and offer', async () => {
  reset(null);
  const guidance = 'Your corrected heater model is CZ225ER.';
  const question = 'Was the remote missing from the original package, or was it lost later?';
  const reply = `${guidance}\n\n${question}\n\n${conditionalConnectionOffers[1]}`;
  const cleaned = `${guidance}\n\n${question}`;
  assert.deepEqual(agentOfferClarification(reply, reply), { reply: cleaned, pendingQuestion: question });
  const { result, message } = await prepareAnswer(reply, {
    status: 'clarify', pendingQuestion: reply, informationNeeded: 'customer'
  });
  assert.equal(message.text, cleaned);
  assert.equal(result.status, 'clarify');
  assert.equal(result.pendingQuestion, question);
  assert.equal(result.offerAgent, false);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.state, null);
});

test('clear imperative detail collection remains distinct from optional agent follow-up wording', () => {
  const request = 'Please provide your model number.';
  const reply = `${request}\n\n${conditionalConnectionOffers[0]}`;
  assert.deepEqual(agentOfferClarification(reply, reply), { reply: request, pendingQuestion: request });
  assert.deepEqual(agentOfferClarification(reply, request), { reply: request, pendingQuestion: request });
  assert.deepEqual(agentOfferClarification(conditionalConnectionOffers[1], conditionalConnectionOffers[1]), {
    reply: '', pendingQuestion: null
  });
  assert.equal(agentOfferClarification('Please provide your model number.', 'Please provide your model number.'), null);
});

test('an essential detail question strips a competing generated offer and supersedes old agent consent', async () => {
  reset('offer_pending');
  const question = 'Was the remote missing from the original package, or was it lost later?';
  const { result, message } = await prepareAnswer(`${question}\n\n${conditionalConnectionOffers[1]}`, {
    status: 'clarify', pendingQuestion: question, informationNeeded: 'customer', offerAgent: true
  });
  assert.equal(message.text, question);
  assert.equal(result.status, 'clarify');
  assert.equal(result.pendingQuestion, question);
  assert.equal(result.offerAgent, false);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.state.status, 'cancelled');
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 0);
  assert.deepEqual(fixture.knowledge, ['yes']);
});

test('agent-offer cleanup preserves guidance in the same paragraph and after an offer', () => {
  const guidance = 'The known model is CZ225ER.';
  assert.equal(withoutTrailingAgentOffer(`${guidance} ${conditionalConnectionOffers[1]}`), guidance);
  assert.equal(withoutTrailingAgentOffer(`${conditionalConnectionOffers[0]}\n\nKeep the heater unplugged.`), 'Keep the heater unplugged.');
  assert.equal(hasAgentOfferQuestion('We can connect you with our support team. Let us know if you would like to proceed.'), true);
  assert.equal(hasAgentOfferQuestion('Would you like an agent?'), true);
  assert.equal(hasAgentOfferQuestion('Would you like our support team to review this?'), true);
  assert.equal(hasAgentOfferQuestion("If you'd like, I can help request an agent follow-up here."), true);
});

test('quoted, negated, hypothetical and informational agent references do not create connection offers', async () => {
  for (const reply of [
    'The manual says "we can connect you with our support team".',
    'The manual says "Contact Mr Brand through the support portal".',
    'For example, contact Mr Brand through our support portal.',
    '> We can connect you with our support team.',
    '`We can connect you with our support team.`',
    'For example, we can connect you with our support team.',
    'Example: we can connect you with our support team.',
    'e.g. we can connect you with our support team.',
    'Imagine we can connect you with our support team.',
    "I don't think we can connect you with our support team.",
    'We cannot connect you with an agent.',
    'Would you like me not to connect you with an agent?',
    'Would you like me to explain what a support representative does?',
    'I can request information about agents and support teams.',
    'Would you like instructions to connect the remote? An agent can explain the policy.',
    'The remote cannot connect to the heater. Our support team has replacement information.'
  ]) {
    reset(null);
    assert.equal(hasAgentOfferQuestion(reply), false, reply);
    assert.equal(withoutTrailingAgentOffer(reply), reply);
    const { message } = await prepareAnswer(reply);
    assert.equal(message.text, reply);
    assert.equal(message.quickReplies, undefined);
    assert.equal(fixture.state, null);
  }
});

test('an active form keeps contact guidance and receives a reminder without a duplicate offer', async () => {
  reset('form_pending');
  const { event, message } = await prepareAnswer(portalGuidance);
  assert.equal(message.text, `${portalGuidance}\n\n${customerMessages.formReminder}`);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.state.status, 'form_pending');
  await confirmHandoffReply(event, { messages: [{ id: 'contact-with-reminder' }] });
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.state.status, 'form_pending');
});

test('a pending intake retains backend missing-accessory review guidance with its form reminder', async () => {
  reset('form_pending');
  const guidance = 'Your model is CZ225ER. Warranty eligibility is unverified; support needs to review the missing remote.';
  const { event, message } = await prepareAnswer(guidance, {
    offerAgent: true, backendWorkflow: 'missing_accessory_review'
  });
  assert.equal(message.text, `${guidance}\n\n${customerMessages.formReminder}`);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.state.status, 'form_pending');
  await confirmHandoffReply(event, { messages: [{ id: 'missing-remote-guidance' }] });
  await processMessageEvent(customerEvent('yes'));
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.sent.at(-1), customerMessages.formReminder);
});

test('an essential product question is resolved before adding an agent-consent question', async () => {
  reset(null);
  const reply = `${phoneGuidance}\n\nWhich model is shown on the product label?`;
  const { message } = await prepareAnswer(reply, { status: 'clarify', pendingQuestion: 'Which model is shown on the product label?' });
  assert.equal(message.text, reply);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.state, null);
});

test('warranty verification requiring an agent offers consent without claiming coverage or starting intake early', async () => {
  reset(null);
  const guidance = 'The purchase date alone does not confirm coverage of this part. Our support team needs to verify the warranty and authorize any replacement.';
  const { event, message } = await prepareAnswer(guidance, { offerAgent: true });
  assert.equal(message.text, `${guidance}\n\n${customerMessages.agentSuggestion}`);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.forms, 0);
  assert.equal(fixture.transfers.length, 0);
  await confirmHandoffReply(event, { messages: [{ id: 'warranty-review-offer' }] });
  await acceptSuggestion('yes please');
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.status, 'form_pending');
  assert.equal(fixture.transfers.length, 0);
});

test('generated warranty submission and review claims are replaced with the saved handoff status', async () => {
  const guidance = 'Keep the receipt and product label for the reviewer.';
  for (const claim of [
    'Your warranty claim has been submitted for human review.',
    'I’ve escalated your warranty claim for review.',
    'Your warranty claim is **under review**.',
    '**Warranty claim status:** Submitted.',
    'Maine aapka warranty claim escalate kar diya hai.',
    'आपका वारंटी दावा समीक्षा के लिए भेज दिया गया है।'
  ]) {
    reset(null);
    const { message } = await prepareAnswer(guidance + ' ' + claim + ' No further action is needed.');
    assert.equal(message.text, [guidance, customerMessages.handoffNotConfirmed, customerMessages.agentSuggestion].join('\n\n'));
    assert.equal(message.quickReplies, undefined);
    assert.equal(fixture.forms, 0);
    assert.equal(fixture.transfers.length, 0);
  }
  reset('form_pending');
  const { message } = await prepareAnswer('Your warranty claim has been submitted for human review.');
  assert.equal(message.text, customerMessages.formReminder);
  assert.equal(fixture.state.status, 'form_pending');
});

test('direct warranty status questions use the workflow without counting as consent', async () => {
  reset('offer_pending');
  fixture.state.data.offerStage = 'invitation';
  await processMessageEvent(customerEvent('Has my warranty claim been submitted?'));
  assert.match(fixture.sent.at(-1).text, /do not have a confirmed transfer/);
  assert.equal(fixture.state.data.offerStage, 'invitation');
  assert.equal(fixture.forms, 0);
  assert.deepEqual(fixture.knowledge, []);

  reset('form_pending');
  await processMessageEvent(customerEvent('Mera warranty claim submit ho gaya?'));
  assert.equal(fixture.sent.at(-1), customerMessages.formReminder);
  assert.equal(fixture.transfers.length, 0);
  assert.deepEqual(fixture.knowledge, []);
  await processMessageEvent(customerEvent('Did you review my receipt?'));
  assert.deepEqual(fixture.knowledge, ['Did you review my receipt?']);
});

test('the agent receives one summary of what the customer already shared before the transfer', async () => {
  reset(null);
  fixture.caseState = { productReference: 'CZ225ER', activeRequest: 'My heater will not turn on' };
  fixture.humanRequested = true;
  await processMessageEvent(customerEvent('Can somebody please call me 929-365-0130'));
  assert.equal(fixture.state.status, 'form_pending');
  assert.equal(fixture.state.data.callbackPhone, '929-365-0130');
  // Asking to be called opens the phone-number form instead of the email form.
  assert.equal(fixture.state.data.contactMethod, 'phone');
  const submission = customerEvent('');
  submission.payload.message.quotedMessage = { message: { id: fixture.state.formMessageId } };
  submission.payload.message.content = { type: 'formResponse', fields: [
    { name: 'name', text: 'Test Customer' }, { name: 'phone', text: '(929) 365-0130' },
    { name: 'category', select: [{ name: 'general' }] }, { name: 'description', text: 'Heater does not turn on.' }
  ] };
  fixture.state.data.categories = [{ name: 'general', label: 'General support', groupId: null }];
  const sentBefore = fixture.sent.length;
  await processMessageEvent(submission);
  const sent = fixture.sent.slice(sentBefore);
  assert.equal(fixture.transfers.length, 1);
  assert.equal(sent.length, 2);
  assert.match(sent[0], /Summary for our support team/);
  assert.match(sent[0], /Product: CZ225ER/);
  assert.match(sent[0], /Request: My heater will not turn on/);
  assert.match(sent[0], /Callback number: 929-365-0130/);
  assert.equal(sent[1], customerMessages.handoff);
});

test('a rejected or unconfirmed transfer cannot send the success reply', async () => {
  for (const [httpStatus, expectedState, expectedReply] of [
    [400, 'failed', customerMessages.handoffFailed],
    [202, 'transfer_unknown', customerMessages.handoffUnknown]
  ]) {
    reset('form_pending');
    fixture.transferStatus = httpStatus;
    fixture.state.data.categories = [{ name: 'general', label: 'General support', groupId: null }];
    const submission = customerEvent('');
    submission.payload.message.quotedMessage = { message: { id: fixture.state.formMessageId } };
    submission.payload.message.content = { type: 'formResponse', fields: [
      { name: 'name', text: 'Test Customer' },
      { name: 'email', email: 'customer@example.test' },
      { name: 'category', select: [{ name: 'general' }] },
      { name: 'description', text: 'Warranty review request.' }
    ] };
    await processMessageEvent(submission);
    assert.equal(fixture.state.status, expectedState);
    assert.equal(fixture.state.data.confirmedAt, undefined);
    assert.ok(fixture.state.data.formData);
    assert.deepEqual(fixture.sent, [expectedReply]);
    assert.equal(fixture.transfers.length, 1);
    assert.equal(fixture.transfers[0].metadata['dataCapture.systemField.group_id'], undefined);
    if (expectedState === 'transfer_unknown') {
      fixture.owner = 'agentWorkspace';
      await processMessageEvent(customerEvent('Has my warranty claim been submitted?'));
      assert.equal(fixture.state.status, 'transferred');
      assert.equal(fixture.sent.at(-1), customerMessages.handoff);
      assert.equal(fixture.transfers.length, 1, 'Ownership reconciliation must not repeat the transfer');
    }
  }
});

test('follow-up policy offers an agent follow-up and retains the external manufacturer identity', async () => {
  reset('offer_pending');
  fixture.state.data.supportPolicy = { mode: 'follow_up', followUpHours: 24 };
  const guidance = 'For manufacturer service, call Example Maker customer support at +1 555 010 0200.';
  const { event, message } = await prepareAnswer(guidance);
  assert.equal(message.text, `${guidance}\n\n${customerMessages.followUpAgentSuggestion}`);
  assert.equal(message.quickReplies, undefined);
  await confirmHandoffReply(event, { messages: [{ id: 'follow-up-offer' }] });
  await acceptSuggestion();
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.data.supportPolicy.mode, 'follow_up');
});

test('a positive reply to a delivered text invitation opens intake in one step', async () => {
  for (const reply of [
    'yes', 'yes please', 'haan', 'हाँ', 'ji', 'connect me to an agent',
    'Yes please god bless', 'yes, I would like a human agent', 'Sure thing'
  ]) {
    reset('offer_pending');
    fixture.state.data.offerStage = 'invitation';
    fixture.state.offerMessageId = 'delivered-plain-invitation';
    await acceptSuggestion(reply);
    assert.deepEqual(fixture.knowledge, []);
  }
  for (const reply of ['yes but first send the manual', 'ok, how do I reset it?', 'no', 'maybe later']) {
    reset('offer_pending');
    fixture.state.data.offerStage = 'invitation';
    fixture.state.offerMessageId = 'delivered-plain-invitation';
    await processMessageEvent(customerEvent(reply));
    assert.equal(fixture.forms, 0, reply);
  }
});

test('an explicit positive payload after a delivered invitation opens intake', async () => {
  reset('offer_pending');
  fixture.state.data.offerStage = 'invitation';
  fixture.state.offerMessageId = 'delivered-plain-invitation';
  const event = customerEvent('');
  event.payload.message.content.payload = 'ESCALATE_TO_AGENT';
  await processMessageEvent(event);
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.status, 'form_pending');
});

test('replaying the positive invitation reply never opens a second form', async () => {
  reset('offer_pending');
  fixture.state.data.offerStage = 'invitation';
  fixture.state.offerMessageId = 'delivered-plain-invitation';
  const event = customerEvent('yes');
  await processMessageEvent(event);
  const sentCount = fixture.sent.length;
  await processMessageEvent(event);
  assert.equal(fixture.sent.length, sentCount);
  assert.equal(fixture.forms, 1);
  assert.equal(fixture.state.status, 'form_pending');
});

test('a declined plain invitation is cancelled and an unrelated later Yes does not revive it', async () => {
  reset('offer_pending');
  fixture.state.data.offerStage = 'invitation';
  fixture.state.offerMessageId = 'delivered-plain-invitation';
  await processMessageEvent(customerEvent('no thanks'));
  assert.equal(fixture.state.status, 'cancelled');
  assert.equal(fixture.forms, 0);
  assert.ok(fixture.sent.every(message => !message.quickReplies));
  await processMessageEvent(customerEvent('yes'));
  assert.deepEqual(fixture.knowledge, ['yes']);
  assert.equal(fixture.forms, 0);
});

test('a product-detail answer is not mistaken for acceptance of a plain invitation', async () => {
  reset('offer_pending');
  fixture.state.data.offerStage = 'invitation';
  fixture.state.offerMessageId = 'delivered-plain-invitation';
  const question = 'Is the fan now oscillating?';
  const { event, message } = await prepareAnswer(question, {
    status: 'clarify', pendingQuestion: question, informationNeeded: 'customer'
  });
  assert.equal(message.text, question);
  assert.equal(message.quickReplies, undefined);
  assert.equal(fixture.state.status, 'cancelled');
  await confirmHandoffReply(event, { messages: [{ id: 'delivered-current-product-question' }] });
  await processMessageEvent(customerEvent('yes'));
  assert.deepEqual(fixture.knowledge, ['yes']);
  assert.equal(fixture.forms, 0);
});

test('undelivered invitations and confirmations retry their own stage without advancing intake', async () => {
  for (const stage of ['invitation', 'confirmation']) {
    reset('offer_sending');
    fixture.state.data.offerStage = stage;
    fixture.state.data.productQuestionPending = true;
    await processMessageEvent(customerEvent('yes'));
    assert.equal(fixture.forms, 0);
    assert.equal(fixture.state.status, 'offer_pending');
    assert.equal(fixture.state.data.offerStage, stage);
    if (stage === 'invitation') {
      assert.equal(fixture.sent.at(-1).quickReplies, undefined);
      assert.equal(fixture.sent.at(-1).text, customerMessages.agentSuggestion);
    } else {
      assert.deepEqual(fixture.sent.at(-1).quickReplies, customerMessages.confirmationButtons);
    }
    await acceptSuggestion();
    assert.equal(fixture.forms, 1);
  }
});

test('orphan and stale agent buttons cannot bypass the initial plain invitation', async () => {
  for (const status of [null, 'cancelled']) {
    for (const value of ['ESCALATE_TO_AGENT', customerMessages.confirmationButtons[0]]) {
      reset(status);
      const event = customerEvent(value === 'ESCALATE_TO_AGENT' ? '' : value);
      if (value === 'ESCALATE_TO_AGENT') event.payload.message.content.payload = value;
      await processMessageEvent(event);
      assert.equal(fixture.forms, 0);
      assert.equal(fixture.transfers.length, 0);
      assert.equal(fixture.state.data.offerStage, 'invitation');
      assert.equal(fixture.sent.at(-1).text, customerMessages.agentSuggestion);
      assert.equal(fixture.sent.at(-1).quickReplies, undefined);
    }
  }
});

test('backend fallback replies invite in plain text and a positive reply opens intake', async () => {
  for (const fallback of [customerMessages.timeout, customerMessages.answerUnavailable, customerMessages.brandUnknown]) {
    reset(null);
    const { event, result, message } = await prepareAnswer(fallback, { status: 'insufficient', offerAgent: true });
    assert.ok(message.text.includes(customerMessages.agentSuggestion));
    assert.equal(message.quickReplies, undefined);
    assert.equal(result.pendingQuestion, null);
    assert.equal(fixture.state.data.offerStage, 'invitation');
    assert.equal(fixture.forms, 0);
    await confirmHandoffReply(event, { messages: [{ id: 'delivered-fallback-invitation' }] });
    await acceptSuggestion();
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.transfers.length, 0);
  }
});

test('form-help and handoff-status questions repeat the current offer stage without accepting it', async () => {
  for (const stage of ['invitation', 'confirmation']) {
    for (const question of ['I cannot find the form', 'any update?']) {
      reset('offer_pending');
      fixture.state.data.offerStage = stage;
      fixture.state.offerMessageId = `delivered-${stage}`;
      await processMessageEvent(customerEvent(question));
      assert.equal(fixture.state.status, 'offer_pending');
      assert.equal(fixture.state.data.offerStage, stage);
      assert.equal(fixture.forms, 0);
      assert.equal(fixture.transfers.length, 0);
      assert.deepEqual(fixture.knowledge, []);
      assert.equal(fixture.sent.length, 1);
      // A status question is answered (nothing was sent to the team yet) before the offer repeats.
      const prefix = question === 'any update?' ? `${customerMessages.requestNotSentYet}\n\n` : '';
      if (stage === 'invitation') {
        assert.equal(fixture.sent[0].text, prefix + customerMessages.agentSuggestion);
        assert.equal(fixture.sent[0].quickReplies, undefined);
      } else {
        assert.equal(fixture.sent[0].text, prefix + customerMessages.agentOffer);
        assert.deepEqual(fixture.sent[0].quickReplies, customerMessages.confirmationButtons);
      }
    }
  }
});

test('clear connection commands open intake for an existing offer when the classifier is unavailable', async () => {
  for (const [status, stage] of [['offer_pending', 'invitation'], ['offer_sending', 'confirmation']]) {
    reset(status);
    fixture.state.data.offerStage = stage;
    fixture.state.offerMessageId = status === 'offer_pending' ? 'delivered-plain-invitation' : null;
    fixture.classifierUnavailable = true;
    await processMessageEvent(customerEvent('connect me to an agent'));
    assert.equal(fixture.classifierCalls, 0);
    assert.equal(fixture.state.status, 'form_pending');
    assert.equal(fixture.forms, 1);
    assert.equal(fixture.transfers.length, 0);
    assert.deepEqual(fixture.knowledge, []);
  }
});

test('connection commands remain distinct from quoted, negated or conditional requests', () => {
  for (const text of [
    'connect me to an agent',
    'please transfer me to your support team',
    'I’d like to speak with a human agent',
    'Can you please connect me with an agent?',
    'yes, connect me to an agent, please'
  ]) assert.equal(acceptsAgentConnectionRequest(text), true, text);
  for (const text of [
    'Do not connect me to an agent.',
    '"connect me to an agent"',
    'For example, connect me to an agent.',
    'If I ask you to connect me to an agent, what happens?',
    'How do I connect to an agent?',
    'connect me to an agent but first send me the manual',
    'I want to speak with an agent after you answer my question'
  ]) assert.equal(acceptsAgentConnectionRequest(text), false, text);
  assert.equal(acceptsAgentOffer('connect me to an agent'), false);
});
