import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { getSupportContext, getExclusiveProductManufacturer, resolveSupportBrand } from '../src/config/brands/index.js';
import { buildSupportSystemPrompt } from '../src/lib/prompt/index.js';
import { buildPlannerMessages, normalizeQueryPlan } from '../src/common/rag/queryPlan/index.js';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';
import { createWebSearch } from '../src/services/rag/webSearch/index.js';
import { createPublicCatalogStore } from '../src/services/knowledge/publicCatalog/index.js';
import { prepareCustomerInput } from '../src/services/warranty/index.js';
import { buildTextMessage } from '../src/services/messaging/messages/index.js';
import { officialDomains } from '../src/common/messaging/officialLinks/index.js';
import { requestsAgentOffer } from '../src/common/messaging/handoff/index.js';
import { normalizeConversationState, updateConversationState } from '../src/common/messaging/context/index.js';

const logger = { log() {}, warn() {} };
const answer = (status, reply, sourceLabels = []) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
  status, reply, sourceLabels, informationNeeded: status === 'insufficient' ? 'knowledge' : 'none', offerAgent: false, pendingQuestion: null
}) }] });
function rag(plan = {}) {
  return { brandKey: 'comfort-zone', plan: { intent: 'knowledge', supportGoal: 'specification', turnType: 'new_question',
    semanticQuery: 'Comfort Zone product features', documentRequest: 'none', filters: {}, ...plan },
  products: [], chunks: [], sources: [], context: '', dynamicEvidenceText: '', errors: [], hasResults: false, recoveryAttempted: false };
}
const fact = (field, value, extra = {}) => ({ field, value, evidence: value, source: 'text', confidence: 'high', ...extra });
const message = (id, text, image = false) => ({ id, content: image
  ? { type: 'image', mediaUrl: 'https://media.smooch.io/synthetic-label.png', text } : { type: 'text', text } });

test('Comfort Zone scope is explicit in both planning and answer policy, while Mr Brands keeps its portfolio', () => {
  assert.equal(getExclusiveProductManufacturer('Comfort Zone'), 'Comfort Zone');
  assert.match(getSupportContext('comfort-zone'), /ONLY Comfort Zone products/);
  assert.match(buildSupportSystemPrompt('comfort-zone'), /do not research, recommend, troubleshoot or prepare warranty claims for another manufacturer/);
  assert.match(buildPlannerMessages('What about Lasko heaters?', { brand: 'Comfort Zone' }).system, /productScope: in_scope\|out_of_scope\|unknown/);
  const plan = normalizeQueryPlan({ productScope: 'out_of_scope', filters: {}, semanticQuery: 'Lasko heater' }, 'Lasko heater', { brand: 'Comfort Zone' });
  assert.equal(plan.productScope, 'out_of_scope');
  assert.equal(getExclusiveProductManufacturer('mr-brand'), null);
  assert.match(getSupportContext('mr-brand'), /umbrella support business/);
});

test('another manufacturer cannot reach answer generation, accessory handoff or web recovery in the Comfort Zone widget', async () => {
  for (const plan of [
    { productScope: 'out_of_scope', supportGoal: 'warranty' },
    { filters: { manufacturerBrand: 'Black & Decker' }, supportGoal: 'warranty' }
  ]) {
    const unexpected = async () => { throw new Error('Outside product reached support/research'); };
    const pipeline = createReplyPipeline({ retrieveKnowledge: async () => rag(plan), generateAnswer: unexpected,
      recoverKnowledge: unexpected, searchWeb: unexpected, logger });
    const result = await pipeline('Comfort Zone', '', 'I need a replacement remote for another brand.', { detailed: true });
    assert.equal(result.status, 'out_of_scope');
    assert.match(result.reply, /Comfort Zone only/);
    assert.equal(result.offerAgent, false);
    assert.equal(requestsAgentOffer(result), false);
    const previous = normalizeConversationState({ productReference: 'CZ225ER', activeRequest: 'Comfort Zone heater support' });
    assert.deepEqual(updateConversationState(previous, 'BLACK+DECKER remote', { ...plan, topicChanged: true, filters: { productName: 'BD123' } }, result), previous);
    assert.equal(result.diagnostics.answerCalls, 0);
    assert.equal(result.diagnostics.webSearchCalls, 0);
    const formResult = await pipeline('Comfort Zone', '', 'Where can I find the Comfort Zone support request form for my BLACK+DECKER product?', { detailed: true });
    assert.equal(formResult.status, 'out_of_scope');
    assert.equal(formResult.offerAgent, false);
  }
});

test('a missing Comfort Zone model keeps the normal knowledge-research path and link button formatting', async () => {
  const url = 'https://www.comfortzoneproducts.com/pages/owners-manuals';
  let researched = 0;
  const pipeline = createReplyPipeline({ retrieveKnowledge: async () => rag({ productScope: 'unknown' }),
    recoverKnowledge: async current => ({ ...current, recoveryAttempted: true }),
    searchWeb: async ({ rag: current }) => { researched++; return { ...current, hasResults: true, webSearchUsed: true, sources: [{ label: 'SOURCE 1', type: 'web' }] }; },
    generateAnswer: async ({ rag: current }) => current.webSearchUsed
      ? answer('answered', `Use the controls described in your Comfort Zone manual. [Official manuals](${url})`, ['SOURCE 1'])
      : answer('insufficient', 'I need the applicable Comfort Zone operating instructions.'), logger });
  const result = await pipeline('Comfort Zone', '', 'Help with my unlisted Comfort Zone heater.', { detailed: true });
  assert.equal(result.status, 'answered');
  assert.equal(researched, 1);
  const payload = buildTextMessage({ text: result.reply, brand: 'Comfort Zone' });
  assert.equal(payload.author.avatarUrl, resolveSupportBrand('comfort-zone').avatarUrl);
  assert.ok(payload.author.avatarUrl);
  assert.notEqual(payload.author.avatarUrl, resolveSupportBrand('mr-brand').avatarUrl);
  assert.equal(payload.content.markdownText, 'Use the controls described in your Comfort Zone manual. Official manuals');
  assert.deepEqual(payload.content.actions, [{ type: 'link', text: 'Official manuals', uri: url }]);
});

test('an answer-stage scope rejection cannot become a Comfort Zone agent offer through foreign contact wording', async () => {
  const pipeline = createReplyPipeline({ retrieveKnowledge: async () => rag({ productScope: 'unknown' }),
    recoverKnowledge: async () => { throw new Error('No recovery for a scope rejection'); },
    generateAnswer: async () => answer('out_of_scope', 'This chat supports Comfort Zone products. Please contact Lasko customer support for your Lasko fan.'), logger });
  const result = await pipeline('Comfort Zone', '', 'My Lasko fan needs help.', { detailed: true });
  assert.equal(result.backendWorkflow, 'product_scope');
  assert.equal(result.offerAgent, false);
  assert.equal(requestsAgentOffer(result), false);
});

test('Comfort Zone general web research is restricted to official domains and rejects another manufacturer source', async () => {
  const requests = [];
  const search = createWebSearch({ model: 'test-model', config: { enabled: true, allowedDomains: [], timeoutMs: 1000,
    answerReserveMs: 0, maxUses: 2, maxTokens: 1000, maxContinuations: 0, maxSources: 4 },
  client: { messages: { async create(payload) { requests.push(payload); return { stop_reason: 'end_turn', content: [
    { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://www.blackanddecker.com/products/foreign' }] },
    { type: 'text', text: 'Foreign product instructions.', citations: [{ type: 'web_search_result_location', url: 'https://www.blackanddecker.com/products/foreign' }] }
  ] }; } } } });
  const initial = rag({ productScope: 'in_scope' });
  assert.equal(await search({ brand: 'Comfort Zone', rag: initial, question: 'Comfort Zone heater specifications' }), initial);
  assert.deepEqual(requests[0].tools[0].allowed_domains, officialDomains('Comfort Zone'));
  assert.match(requests[0].system, /Research only Comfort Zone products/);
  assert.equal(await search({ brand: 'Comfort Zone', rag: rag({ productScope: 'out_of_scope' }), question: 'BLACK+DECKER help' }).then(result => result.webSearchUsed), undefined);
  assert.equal(requests.length, 1);
});

test('Comfort Zone catalog and links exclude other portfolio brands', async () => {
  const store = createPublicCatalogStore({ limit: 10000,
    searchStructuredProducts: async () => ({ products: [], hasMore: false }),
    getCatalogSummary: async () => ({ totalProducts: 41, categories: [], manufacturers: [{ manufacturerBrand: 'Comfort Zone', productCount: 41 }] }) });
  const catalog = await store.searchStructuredProducts('comfort-zone', {}, { withMetadata: true });
  assert.equal(catalog.products.length, 155);
  assert.ok(catalog.products.every(product => product.manufacturerBrand === 'Comfort Zone'));
  const summary = await store.getCatalogSummary('comfort-zone');
  assert.ok(summary.manufacturers.every(row => row.manufacturerBrand === 'Comfort Zone'));
  const payload = buildTextMessage({ brand: 'Comfort Zone', text: 'Product details. [Comfort Zone](https://www.comfortzoneproducts.com/) [Other brand](https://www.blackanddecker.com/)' });
  assert.deepEqual(payload.content.actions.map(action => action.uri), ['https://www.comfortzoneproducts.com/']);
  assert.ok(!payload.content.markdownText.includes('https://'));
});

test('Comfort Zone warranty intake reuses the receipt and reaches human review for its own product', async () => {
  const text = 'I want a warranty claim for Comfort Zone CZ225ER. It does not heat. Bought 2026-05-10 from Example Store.';
  let prepared = await prepareCustomerInput({ brand: 'Comfort Zone', message: message('one', text), text },
    { extract: async () => ({ intent: 'claim', facts: [fact('manufacturerBrand', 'Comfort Zone'), fact('model', 'CZ225ER'),
      fact('issue', 'does not heat'), fact('purchaseDate', '2026-05-10'), fact('retailer', 'Example Store')], uploads: [] }) });
  assert.match(prepared.result.reply, /receipt/);
  assert.equal(prepared.result.offerAgent, false);
  const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).png().toBuffer();
  prepared = await prepareCustomerInput({ brand: 'Comfort Zone', message: message('two', 'Receipt attached', true), text: 'Receipt attached', state: prepared.state },
    { download: async () => photo, extract: async () => ({ intent: 'claim', facts: [], uploads: [{ index: 0, kind: 'receipt', readable: true, summary: 'Receipt for Comfort Zone CZ225ER.' }] }) });
  assert.equal(prepared.state.warranty.status, 'ready_for_review');
  assert.equal(prepared.state.warranty.details.manufacturerBrand.value, 'Comfort Zone');
  assert.match(prepared.result.reply, /human must review/i);
  assert.match(prepared.result.reply, /has not yet been submitted or approved/);
  assert.equal(prepared.result.offerAgent, true);
});

test('another brand reported on an uploaded label cannot open Comfort Zone warranty intake or overwrite the saved case', async () => {
  const state = { productReference: 'CZ225ER' };
  const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).png().toBuffer();
  const prepared = await prepareCustomerInput({ brand: 'Comfort Zone', message: message('one', 'I need a warranty claim', true),
    text: 'I need a warranty claim', state }, { download: async () => photo, extract: async () => ({ intent: 'claim', newClaim: true,
    facts: [fact('manufacturerBrand', 'BLACK+DECKER', { source: 'image', uploadIndex: 0 }), fact('model', 'BDST500001APB', { source: 'image', uploadIndex: 0 })],
    uploads: [{ index: 0, kind: 'label', readable: true, summary: 'BLACK+DECKER product label.' }] }) });
  assert.equal(prepared.result.status, 'out_of_scope');
  assert.equal(prepared.result.offerAgent, false);
  assert.deepEqual(prepared.state, state);
  const mr = await prepareCustomerInput({ brand: 'Mr Brand', message: message('two', 'Warranty claim for BLACK+DECKER BDST500001APB'),
    text: 'Warranty claim for BLACK+DECKER BDST500001APB' }, { extract: async () => ({ intent: 'claim', facts: [fact('manufacturerBrand', 'BLACK+DECKER'), fact('model', 'BDST500001APB')], uploads: [] }) });
  assert.equal(mr.result.status, 'clarify');
  assert.equal(mr.result.backendWorkflow, 'warranty_intake');
});
