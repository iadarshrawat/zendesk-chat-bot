import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import sharp from 'sharp';
process.env.BOT_SUPPORT_MODE = 'follow_up';
process.env.BOT_SUPPORT_PHONE = '1-800-555-0100';
delete process.env.CATEGORY_OBJECT_NAME;

// The real dispatcher and handoff state machine; only Sunshine, SQL and the classifier are replaced.
const fixture = { state: null, sent: [], forms: [], knowledge: [], transfers: [], humanRequested: false, owner: 'test-bot' };
globalThis.supportRecoveryFixture = fixture;
const mocks = new Map([
  ['../src/models/handoff/index.js', `
    export async function loadHandoff() { return structuredClone(globalThis.supportRecoveryFixture.state); }
    export async function saveHandoff(previous, next) {
      const saved = { ...next, revision: (previous?.revision || 0) + 1 };
      globalThis.supportRecoveryFixture.state = structuredClone(saved);
      return saved;
    }`],
  ['../src/services/messaging/messages/index.js', `
    export async function sendSunshineMessage(id, message) {
      globalThis.supportRecoveryFixture.sent.push(typeof message === 'string' ? message : message.text);
      return { messages: [{ id: 'delivered-' + globalThis.supportRecoveryFixture.sent.length }] };
    }
    export async function sendSunshineForm(id, fields, options) {
      globalThis.supportRecoveryFixture.forms.push({ fields, prompt: options?.prompt });
      return { messages: [{ id: 'form-' + globalThis.supportRecoveryFixture.forms.length }] };
    }`],
  ['../src/services/messaging/events/index.js', `
    export async function loadCustomerContext() { return ['', {}]; }
    export async function processCustomerMessage(event) { globalThis.supportRecoveryFixture.knowledge.push(event.payload.message.content.text); }`],
  ['../src/services/escalation/intent/index.js', `export async function wantsHumanSupport() { return globalThis.supportRecoveryFixture.humanRequested; }`],
  ['../src/api/sunshine/client/index.js', `export function createSunshineClient() { return {}; }`],
  ['../src/api/sunshine/conversations/index.js', `
    export async function passConversationControl(client, conversationId, metadata) {
      globalThis.supportRecoveryFixture.transfers.push(metadata);
      globalThis.supportRecoveryFixture.owner = 'agentWorkspace';
      return { status: 200 };
    }
    export async function fetchSunshineConversation(client, id) {
      return { data: { conversation: { id, activeSwitchboardIntegration: globalThis.supportRecoveryFixture.owner } } };
    }`],
  ['../src/api/zendesk/client/index.js', `export async function createZendeskClient() { return {}; }`],
  ['../src/services/businessHours/index.js', `
    export async function isWithinBusinessHours() { return { withinHours: true, verified: true }; }
    export async function getBusinessHoursReply() { return 'Hours.'; }`]
].map(([relative, source]) => [new URL(relative, import.meta.url).href, source]));
const hooks = registerHooks({ load(url, context, nextLoad) {
  return mocks.has(url) ? { format: 'module', shortCircuit: true, source: mocks.get(url) } : nextLoad(url, context);
} });
const { processMessageEvent } = await import('../src/services/messaging/dispatch/index.js');
const { customerMessages } = await import('../src/lib/message/index.js');
const { prepareCustomerInput } = await import('../src/services/warranty/index.js');
const { RAG_CONFIG } = await import('../src/config/rag/index.js');
const { createReplyPipeline } = await import('../src/services/rag/replyPipeline/index.js');
const { createResponseBudget, runWithResponseBudget } = await import('../src/common/utils/responseBudget/index.js');
const { contextualFallback } = await import('../src/common/messaging/fallback/index.js');
const { isMissingAccessoryCase } = await import('../src/common/rag/queryPlan/index.js');
const { getSupportPhone } = await import('../src/config/brands/index.js');
test.after(() => {
  hooks.deregister();
  delete globalThis.supportRecoveryFixture;
  delete process.env.BOT_SUPPORT_PHONE;
});

function reset(status = null, data = {}) {
  Object.assign(fixture, { sent: [], forms: [], knowledge: [], transfers: [], humanRequested: false, owner: 'test-bot',
    state: status ? { conversationId: 'c1', webUserId: 'u1', attemptId: 'a1', status, revision: 1, formMessageId: 'form-0', data } : null });
}
let sequence = 0;
function customerEvent(text) {
  sequence += 1;
  return { id: `e${sequence}`, createdAt: new Date().toISOString(), payload: {
    conversation: { id: 'c1', brandId: 'test-brand', activeSwitchboardIntegration: 'test-bot' },
    message: { id: `m${sequence}`, author: { type: 'user', userId: 'u1' }, content: { type: 'text', text } } } };
}
const fieldNames = form => form.fields.map(field => field.name);

test('asking to talk by phone opens the phone-number form and gives the configured number to call', async () => {
  reset();
  fixture.humanRequested = true;
  await processMessageEvent(customerEvent('Can I talk to a service rep via phone?'));
  assert.equal(fixture.forms.length, 1);
  assert.deepEqual(fieldNames(fixture.forms[0]), ['name', 'phone', 'category', 'description']);
  assert.equal(fixture.state.data.contactMethod, 'phone');
  assert.match(fixture.sent[0], /call our support team at 1-800-555-0100/);
  assert.match(fixture.sent[0], /request a call back/);
});

test('a customer without email gets the phone form instead of being stuck on the email form', async () => {
  reset('form_pending', { contactMethod: 'email', categories: [{ name: 'general', label: 'General support', groupId: null }],
    supportPolicy: { mode: 'follow_up', followUpHours: 24 } });
  for (const text of ['I do not have email', 'Can not fill out form because I have no email address']) {
    await processMessageEvent(customerEvent(text));
  }
  // The second message arrives after the phone form; it is not swapped again, just answered.
  assert.equal(fixture.forms.length, 1);
  assert.deepEqual(fieldNames(fixture.forms[0]), ['name', 'phone', 'category', 'description']);
  assert.ok(fixture.sent[0].startsWith(customerMessages.noEmailLine));
  assert.equal(fixture.sent.at(-1), customerMessages.phoneFormNoEmailNeeded);
  assert.equal(fixture.knowledge.length, 0);
  assert.equal(fixture.state.status, 'form_pending');

  // An offer still waiting for a yes also opens the phone form when the customer says they have no email.
  reset('offer_pending', { offerStage: 'invitation' });
  await processMessageEvent(customerEvent("I don't have an email address"));
  assert.deepEqual(fieldNames(fixture.forms[0]), ['name', 'phone', 'category', 'description']);
});

test('an "ok" or "what info do you need" to the open form is answered at once without a knowledge lookup', async () => {
  reset('form_pending', { contactMethod: 'phone', categories: [{ name: 'general', label: 'General support', groupId: null }],
    supportPolicy: { mode: 'follow_up', followUpHours: 24 } });
  await processMessageEvent(customerEvent('That would be ok'));
  await processMessageEvent(customerEvent('What info do you need'));
  assert.deepEqual(fixture.sent, [customerMessages.formAcknowledged('phone'), customerMessages.formFieldsHelp('phone')]);
  assert.match(fixture.sent[1], /name, your phone number, an issue category/);
  assert.equal(fixture.knowledge.length, 0);
  assert.equal(fixture.state.status, 'form_pending');
  // A real product question still reaches the knowledge pipeline.
  await processMessageEvent(customerEvent('What is the wattage of the CZ220?'));
  assert.equal(fixture.knowledge.length, 1);
});

test('a phone-only request transfers without an email and tells the customer we will call', async () => {
  reset();
  fixture.humanRequested = true;
  await processMessageEvent(customerEvent('please call me back'));
  const formId = fixture.state.formMessageId;
  const submit = fields => {
    const event = customerEvent('');
    event.payload.message.quotedMessage = { message: { id: formId } };
    event.payload.message.content = { type: 'formResponse', fields };
    return processMessageEvent(event);
  };
  const base = [{ name: 'name', text: 'Pat' }, { name: 'category', select: [{ name: 'general' }] }, { name: 'description', text: 'Heater stopped.' }];
  await submit([...base, { name: 'phone', text: 'call me' }]);
  assert.equal(fixture.sent.at(-1), customerMessages.formInvalidPhone);
  assert.equal(fixture.transfers.length, 0);

  await submit([...base, { name: 'phone', text: '+1 (929) 365-0130' }]);
  assert.equal(fixture.transfers.length, 1);
  const metadata = fixture.transfers[0];
  assert.equal(metadata['dataCapture.systemField.requester.email'], undefined);
  assert.match(metadata['dataCapture.systemField.tags'], /phone_callback/);
  assert.equal(fixture.sent.at(-1), customerMessages.followUpPhoneHandoff(24));
});

test('"will I hear back?" before any request is answered honestly, then the offer repeats', async () => {
  reset('offer_pending', { offerStage: 'invitation' });
  fixture.state.offerMessageId = 'delivered-offer';
  await processMessageEvent(customerEvent('Will I hear back from them regarding our messages here?'));
  assert.equal(fixture.forms.length, 0);
  assert.ok(fixture.sent[0].startsWith(customerMessages.requestNotSentYet));
  assert.match(fixture.sent[0], /reply “yes”/);
});

// Warranty intake with the evidence model replaced by fixed extractions.
const textMessage = (text, id = 'w1') => ({ id, content: { type: 'text', text } });
const reviewState = {
  status: 'ready_for_review', lastAsked: '', unavailable: ['receipt', 'purchaseDate', 'retailer'], asked: {},
  details: {
    model: { value: 'CZQTV5M', evidence: 'CZQTV5M', source: 'text', messageId: 'a' },
    issue: { value: 'Element broken', evidence: 'Element broken', source: 'text', messageId: 'b' }
  }
};

test('validating or checking a warranty starts the intake even when the model reads it as a question', async () => {
  const extract = async () => ({ intent: 'information', facts: [], uploads: [] });
  const out = await prepareCustomerInput({ message: textMessage('I need to validate a warranty'), text: 'I need to validate a warranty',
    state: {}, brand: 'Mr Brand' }, { extract });
  assert.equal(out.result.backendWorkflow, 'warranty_intake');
  assert.equal(out.state.warranty.status, 'collecting');
});

test('a finished warranty summary is not repeated, and "just buy the part" stops the claim questions', async () => {
  const other = async () => ({ intent: 'other', facts: [], uploads: [] });
  const claim = async () => ({ intent: 'claim', facts: [], uploads: [] });
  const state = { warranty: reviewState };
  const quiet = await prepareCustomerInput({ message: textMessage('ok thanks'), text: 'ok thanks', state, brand: 'Mr Brand' },
    { extract: other });
  assert.equal(quiet.result, null);
  assert.equal(quiet.state.warranty.status, 'ready_for_review');

  // "Use the information I gave" / "send email instead" after the summary: point to it, offer the follow-up, no reprint.
  // The extractor re-reading the same model from an earlier message is not new evidence.
  const reread = async () => ({ intent: 'claim', uploads: [],
    facts: [{ field: 'model', value: 'CZQTV5M', evidence: 'CZQTV5M', source: 'text', confidence: 'high' }] });
  for (const text of ['Please use information I have given.', 'So send email instead']) {
    const pointed = await prepareCustomerInput({ message: textMessage(text, 'w5'), text, state: { ...state, warranty: reviewState },
      brand: 'Mr Brand', history: 'User: CZQTV5M' }, { extract: reread });
    assert.equal(pointed.result.reply, customerMessages.warrantySummaryReady, text);
    assert.equal(pointed.result.offerAgent, true);
    assert.equal(pointed.state.warranty.status, 'ready_for_review');
  }

  const again = await prepareCustomerInput({ message: textMessage('Please continue my warranty claim'), text: 'Please continue my warranty claim',
    state, brand: 'Mr Brand' }, { extract: claim });
  assert.equal(again.result.backendWorkflow, 'warranty_review');

  const buy = await prepareCustomerInput({ message: textMessage('Just would like to purchase the replacement part'),
    text: 'Just would like to purchase the replacement part', state, brand: 'Mr Brand' }, { extract: claim });
  assert.equal(buy.result.reply, customerMessages.partPurchaseRequest);
  assert.equal(buy.result.offerAgent, true);
  assert.equal(buy.state.warranty.status, 'cancelled');
  assert.equal(buy.state.warranty.details.model.value, 'CZQTV5M');
});

test('an impatient customer mid-intake gets the collected details and a hand-over, not another question', async () => {
  const collecting = { warranty: { ...reviewState, status: 'collecting', unavailable: [], lastAsked: 'purchaseDate', asked: { receipt: 2, purchaseDate: 1 } } };
  const out = await prepareCustomerInput({ message: textMessage('I need a replacement!!'), text: 'I need a replacement!!',
    state: collecting, brand: 'Mr Brand' }, { extract: async () => ({ intent: 'claim', facts: [], uploads: [] }) });
  assert.equal(out.result.backendWorkflow, 'warranty_review');
  assert.equal(out.result.offerAgent, true);
  assert.match(out.result.reply, /Reported purchase date: not provided in this chat yet/);
  assert.match(out.result.reply, /Proof of purchase: not provided in this chat yet/);
  assert.doesNotMatch(out.result.reply, /customer cannot supply/);
});

test('a hedged answer is recorded even when the extractor was unsure of it', async () => {
  const { mergeWarrantyEvidence, normalizeWarranty } = await import('../src/common/messaging/warranty/index.js');
  const asking = normalizeWarranty({ ...reviewState, status: 'collecting', unavailable: ['receipt', 'purchaseDate'], lastAsked: 'retailer' });
  const merged = mergeWarrantyEvidence(asking, { intent: 'claim', facts: [
    { field: 'retailer', value: 'Amazon', evidence: 'purchase from Amazon', source: 'text', confidence: 'medium' }] },
  { text: 'I think it was purchase from Amazon', messageId: 'w9' });
  assert.equal(merged.details.retailer.value, 'Amazon (customer is not certain)');
});

test('"let me check" waits for the receipt instead of recording it as missing or moving on', async () => {
  const asking = { warranty: { ...reviewState, status: 'collecting', unavailable: [], lastAsked: 'receipt', asked: { receipt: 1 } } };
  // The model wrongly reads "Let me check" as "cannot supply the receipt".
  const extract = async () => ({ intent: 'claim', facts: [], uploads: [], unavailable: [{ field: 'receipt', evidence: 'Let me check' }] });
  const out = await prepareCustomerInput({ message: textMessage('Let me check'), text: 'Let me check', state: asking, brand: 'Mr Brand' }, { extract });
  assert.match(out.result.reply, /take your time.*upload the receipt or order confirmation here/i);
  assert.deepEqual(out.state.warranty.unavailable, []);
  assert.equal(out.state.warranty.asked.receipt, 1);
  assert.equal(out.state.warranty.lastAsked, 'receipt');

  // A short deferral is never stored as the answer to the pending question.
  const { mergeWarrantyEvidence, normalizeWarranty } = await import('../src/common/messaging/warranty/index.js');
  const merged = mergeWarrantyEvidence(normalizeWarranty({ ...asking.warranty, lastAsked: 'retailer' }), { intent: 'claim', facts: [] },
    { text: 'let me look for it', messageId: 'w2' });
  assert.equal(merged.details.retailer, undefined);
});

test('"where do I find that?" explains where the pending detail is instead of ending the intake', async () => {
  const asking = { warranty: { ...reviewState, status: 'collecting', unavailable: ['receipt'], lastAsked: 'purchaseDate', asked: { purchaseDate: 1 },
    details: { ...reviewState.details, retailer: { value: 'Amazon.com', evidence: 'Amazon.com', source: 'text', messageId: 'c' } } } };
  const extract = async () => ({ intent: 'other', facts: [], uploads: [], unavailable: [{ field: 'purchaseDate', evidence: 'Where do I find the information' }] });
  const text = 'Where do I find the information you need';
  const out = await prepareCustomerInput({ message: textMessage(text), text, state: asking, brand: 'Mr Brand' }, { extract });
  assert.match(out.result.reply, /purchase date is on your receipt.*Amazon account under Your Orders/);
  assert.deepEqual(out.state.warranty.unavailable, ['receipt']);
  assert.equal(out.state.warranty.status, 'collecting');
  assert.equal(out.state.warranty.asked.purchaseDate, 1);
});

test('"lost proof of purchase" marks only the receipt as unavailable, and a hedged retailer after the summary updates it', async () => {
  const { mergeWarrantyEvidence, normalizeWarranty } = await import('../src/common/messaging/warranty/index.js');
  const start = normalizeWarranty({ status: 'collecting', details: reviewState.details });
  const lost = mergeWarrantyEvidence(start, { intent: 'claim', facts: [], unavailable: ['receipt', 'purchaseDate', 'retailer']
    .map(field => ({ field, evidence: 'Lost proof of purchase' })) }, { text: 'Lost proof of purchase', messageId: 'w3' });
  assert.deepEqual(lost.unavailable, ['receipt']);
  // A plain "Do not know" counts for the question that was asked.
  const unknown = mergeWarrantyEvidence({ ...lost, lastAsked: 'purchaseDate' }, { intent: 'claim', facts: [], unavailable: ['purchaseDate', 'retailer']
    .map(field => ({ field, evidence: 'Do not know' })) }, { text: 'Do not know', messageId: 'w4' });
  assert.deepEqual(unknown.unavailable.sort(), ['purchaseDate', 'receipt']);
  // A model number or "send email instead" in reply to the receipt question is not "cannot supply".
  for (const text of ['#CZ2798', 'So send email instead']) {
    const misread = mergeWarrantyEvidence({ ...start, lastAsked: 'receipt' }, { intent: 'claim', facts: [], unavailable: [{ field: 'receipt', evidence: text }] },
      { text, messageId: 'w7' });
    assert.deepEqual(misread.unavailable, [], text);
  }
  const emailInstead = await prepareCustomerInput({ message: textMessage('So send email instead', 'w8'), text: 'So send email instead',
    state: { warranty: { ...start, lastAsked: 'purchaseDate', asked: { receipt: 1, purchaseDate: 1 } } }, brand: 'Mr Brand' },
  { extract: async () => ({ intent: 'claim', facts: [], uploads: [], unavailable: [{ field: 'purchaseDate', evidence: 'send email instead' }] }) });
  assert.equal(emailInstead.result.backendWorkflow, 'warranty_review');
  assert.match(emailInstead.result.reply, /Reported purchase date: not provided in this chat yet/);

  const extract = async () => ({ intent: 'other', uploads: [], facts: [
    { field: 'retailer', value: 'Amazon', evidence: 'purchase from Amazon', source: 'text', confidence: 'medium' }] });
  const text = 'I think it was purchase from Amazon';
  const out = await prepareCustomerInput({ message: textMessage(text, 'w6'), text, state: { warranty: reviewState }, brand: 'Mr Brand' }, { extract });
  assert.match(out.result.reply, /Retailer: Amazon \(customer is not certain\)/);
  assert.doesNotMatch(out.result.reply, /Retailer: customer cannot supply/);
});

test('one malformed answer audit is retried instead of discarding a good answer', async () => {
  let audits = 0;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => ({ plan: { intent: 'knowledge', supportGoal: 'troubleshooting', turnType: 'new_question', filters: {} },
      productIdentity: { status: 'resolved' }, sources: [{ label: 'PRODUCT 1', type: 'product' }], products: [{ productId: 'CZ798' }],
      chunks: [], context: 'CZ798 has a power light on the front panel.', hasResults: true, errors: [], recoveryAttempted: false }),
    generateAnswer: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ status: 'answered',
      reply: 'Check whether the front power light comes on.', sourceLabels: ['PRODUCT 1'], pendingQuestion: null, informationNeeded: 'none', offerAgent: false }) }] }),
    auditAnswer: async () => {
      audits += 1;
      if (audits === 1) return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"verified": tru' }] };
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ verified: true, reason: 'verified', sourceLabels: ['PRODUCT 1'] }) }] };
    },
    logger: { log() {}, warn() {} }
  });
  const result = await pipeline('Mr Brand', '', 'My CZ798 does not turn on', { detailed: true });
  assert.equal(audits, 2);
  assert.equal(result.status, 'answered');
  assert.equal(result.reply, 'Check whether the front power light comes on.');
});

test('a photo reaches the answer as product details only, and an unreadable photo gets a direct request', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const photo = id => ({ id, content: { type: 'image', mediaUrl: 'https://media.smooch.io/label.png', mediaType: 'image/png' } });
  const download = async () => png;

  const unreadable = await prepareCustomerInput({ message: photo('p1'), text: '', state: {}, brand: 'Mr Brand' }, {
    download, extract: async () => ({ intent: 'other', facts: [], uploads: [{ index: 0, kind: 'other', readable: false, summary: '' }] })
  });
  assert.equal(unreadable.result.reply, customerMessages.photoDetailsUnreadable);

  const label = await prepareCustomerInput({ message: photo('p2'), text: '', state: {}, brand: 'Mr Brand' }, {
    download, extract: async () => ({ intent: 'other', uploads: [
      { index: 0, kind: 'label', readable: true, summary: 'Rating label shows CZ230ER, 240V, 7500W' },
      { index: 1, kind: 'receipt', readable: true, summary: 'Amazon order 112-2998427 for 59.99' }],
    facts: [
      { field: 'model', value: 'CZ230ER', evidence: 'CZ230ER', source: 'image', confidence: 'high', uploadIndex: 0 },
      { field: 'manufacturerBrand', value: 'Comfort Zone', evidence: 'Comfort Zone', source: 'image', confidence: 'high', uploadIndex: 0 }] })
  });
  assert.equal(label.result, null);
  assert.match(label.question, /label reports model: CZ230ER/);
  assert.match(label.question, /photo shows brand: Comfort Zone/);
  assert.match(label.question, /Rating label shows CZ230ER/);
  assert.doesNotMatch(label.question, /Amazon|112-2998427/);

  RAG_CONFIG.conversation.imageReaderEnabled = false;
  try {
    let downloads = 0;
    const off = await prepareCustomerInput({ message: photo('p3'), text: '', state: {}, brand: 'Mr Brand' }, {
      download: async () => { downloads += 1; return png; }, extract: async () => ({ intent: 'other', facts: [], uploads: [] })
    });
    assert.equal(downloads, 0);
    assert.equal(off.result.backendWorkflow, 'attachment_help');
  } finally {
    RAG_CONFIG.conversation.imageReaderEnabled = true;
  }
});

test('with little time left the answer is delivered instead of starting recovery or web research', async () => {
  const calls = { recovery: 0, web: 0 };
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => ({ plan: { filters: {}, turnType: 'question', topicChanged: false, documentRequest: 'none', supportGoal: 'troubleshooting' },
      context: '', sources: [], hasResults: false, errors: [], products: [], chunks: [], productIdentity: { status: 'unresolved' }, recoveryAttempted: false }),
    generateAnswer: async () => ({ content: [{ type: 'text', text: JSON.stringify({ status: 'insufficient',
      reply: 'I do not have documentation for the CZ449R-EC.', sourceLabels: [], pendingQuestion: null, informationNeeded: 'knowledge', offerAgent: false }) }] }),
    recoverKnowledge: async rag => { calls.recovery += 1; return rag; },
    searchWeb: async ({ rag }) => { calls.web += 1; return rag; },
    logger: { log() {}, warn() {} }
  });
  const budget = createResponseBudget({ receivedAt: Date.now(), timeoutMs: 9000, targetMs: 5000, reserveMs: 1000 });
  try {
    const result = await runWithResponseBudget(budget, () => pipeline('Mr Brand', '', 'My CZ449R-EC smells when it runs', { detailed: true }));
    assert.equal(calls.recovery, 0);
    assert.equal(calls.web, 0);
    assert.equal(result.diagnostics.recoverySkippedReason, 'response_budget');
    assert.equal(result.offerAgent, true);
  } finally {
    budget.dispose();
  }
  // Without a turn budget (maintenance, tests) research still runs.
  await pipeline('Mr Brand', '', 'My CZ449R-EC smells when it runs', { detailed: true });
  assert.equal(calls.recovery + calls.web > 0, true);
});

test('fallbacks name the model typed now, avoid internal wording and answer parts requests as parts', () => {
  const timeout = contextualFallback('Comfort zone cz83919 and I was talking about the heat section', { productReference: 'ceramic plug in space heater' }, { timeout: true });
  assert.match(timeout, /for CZ83919 in time/);
  assert.doesNotMatch(timeout, /within this response|ceramic plug in space heater/);
  assert.match(contextualFallback('I need parts for my Road & Home RVPO63 shower faucet', {}), /parts information for RVPO63.*whether parts are available/);
  // Unverifiable is not an outage: no "right now" that invites the same question again. Outages keep it.
  const notFound = contextualFallback('I need the manual for the CZ83350', { requestedDocument: 'manual' });
  assert.match(notFound, /couldn't find the requested instruction manual for CZ83350 in the information I can check/);
  assert.doesNotMatch(notFound, /right now/);
  assert.match(contextualFallback('Why is my CZ798 loud?', {}, { unavailable: true }), /could not retrieve .* for CZ798 right now/);
  // Troubleshooting already done: a person should review it, not another lookup.
  const done = contextualFallback("Fan doesn't work and heater won't stay on. I've done all the trouble shooting and it still doesn't work", { productReference: 'CZ798' });
  assert.match(done, /Since CZ798 still is not working, our support team should review it/);
});

test('missing pieces, rods and remotes reported with missing paperwork start the missing-part review', () => {
  for (const text of ['It’s missing a piece. Is it possible to have that piece sent to me?', 'The extension rod is missing.',
    'My heater came without the remote and the instructions']) assert.equal(isMissingAccessoryCase(text, {}), true, text);
  for (const text of ['the base of my heater gets very hot', 'how do I install the base?', 'I lost my receipt']) {
    assert.equal(isMissingAccessoryCase(text, {}), false, text);
  }
});

test('the support phone comes only from configuration and malformed numbers are ignored', () => {
  assert.equal(getSupportPhone('mr-brand'), '1-800-555-0100');
  process.env.BOT_SUPPORT_PHONE = 'call us';
  assert.equal(getSupportPhone('mr-brand'), '');
  process.env.BOT_SUPPORT_PHONE = '1-800-555-0100';
});
