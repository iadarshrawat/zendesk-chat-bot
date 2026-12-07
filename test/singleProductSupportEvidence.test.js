import assert from 'node:assert/strict';
import test from 'node:test';
import { createRetrievalPipeline } from '../src/services/rag/retrievalPipeline/index.js';
import { evidenceFingerprint } from '../src/common/rag/evidenceContext/index.js';

const target = {
  productId: '225', productName: 'Comfort Zone CZ225ER Ceiling Heater', modelIds: ['CZ225ER'],
  manufacturerBrand: 'Comfort Zone', warrantyMonths: 12, documentId: 'catalog-225'
};
const neighbor = {
  productId: '206', productName: 'Comfort Zone CZ2062 Infrared Heater', modelIds: ['CZ2062'],
  manufacturerBrand: 'Comfort Zone', specifications: { remoteBattery: 'CR2025' }, documentId: 'catalog-206'
};
const productChunk = {
  id: 'manual-225', documentId: 'manual-225', documentScope: 'product', productId: '225',
  productName: target.productName, content: 'Instructions for the CZ225ER heater.', distance: 0.1
};
const policyChunk = {
  id: 'brand-policy', documentId: 'brand-policy', documentScope: 'brand',
  content: 'Warranty service requires review of the applicable purchase details.', distance: 0.2
};

function harness(overrides = {}, { initialCatalogHasTarget = false, exactProducts = [target], exactHasMore = false } = {}) {
  const calls = [];
  const plan = {
    intent: 'product_search', supportGoal: 'warranty', turnType: 'follow_up',
    filters: { productName: 'cz225er', manufacturerBrand: 'comfort zone' },
    semanticQuery: 'Missing remote for CZ225ER; applicable replacement and warranty service.',
    alternativeQueries: ['CZ225ER applicable warranty service requirements'], requestedConstraints: [],
    requiresProductIdentity: false, mustReturnAll: false, ...overrides
  };
  const pipeline = createRetrievalPipeline({
    config: { compactContext: true, finalChunkCount: 5, recoveryEnabled: true, maxRecoveryQueries: 2 },
    createQueryPlan: async () => structuredClone(plan),
    embedQuery: async () => [1],
    getCatalogSummary: async () => ({ categories: [], manufacturers: [] }),
    searchStructuredProducts: async (brand, filters, options) => {
      assert.equal(brand, 'mr-brand');
      calls.push({ filters, options });
      if (options.exactReference) return { products: exactProducts, hasMore: exactHasMore };
      // A different requested filter can miss, causing the actual pipeline to
      // broaden its catalog lookup while the exact model remains resolved.
      if (Object.keys(filters).length) return { products: initialCatalogHasTarget ? [target] : [], hasMore: false };
      return { products: [neighbor, target], hasMore: true };
    },
    searchKnowledgeChunks: async (brand, vector, filters) => {
      assert.equal(brand, 'mr-brand');
      if (!filters.documentScopes) return [];
      if (filters.documentScopes.includes('product')) {
        assert.deepEqual(filters.productIds, ['225']);
        return [productChunk];
      }
      return [policyChunk];
    }
  });
  return { ...pipeline, calls };
}

for (const supportGoal of ['setup', 'operation', 'troubleshooting', 'maintenance', 'warranty', 'return']) {
  test(`resolved ${supportGoal} evidence excludes neighboring catalog models despite a product_search plan`, async () => {
    const pipeline = harness({ supportGoal });
    const rag = await pipeline.retrieveKnowledge({ brand: 'Mr Brand', question: 'My CZ225ER needs support.' });
    assert.equal(rag.productIdentity.status, 'resolved');
    assert.equal(rag.structuredBroadened, true);
    assert.ok(pipeline.calls.some(call => Object.keys(call.filters).length === 0));
    assert.deepEqual(rag.products, [target]);
    assert.equal(rag.productsTruncated, false);
    assert.ok(!rag.context.includes('CZ2062'));
    assert.ok(!rag.context.includes('CR2025'));
    assert.ok(!rag.context.includes('CATALOG LIMIT'));
    assert.deepEqual(rag.sources.map(({ label, documentId }) => ({ label, documentId })), [
      { label: 'PRODUCT 1', documentId: 'catalog-225' },
      { label: 'SOURCE 1', documentId: 'manual-225' },
      { label: 'SOURCE 2', documentId: 'brand-policy' }
    ]);
    assert.ok(rag.productEvidenceText.includes('[PRODUCT 1]'));
    assert.ok(rag.productEvidenceText.includes('CZ225ER'));
    assert.deepEqual(rag.chunks, [productChunk, policyChunk]);
  });
}

test('catalog recovery cannot reintroduce unrelated models into resolved single-product support evidence', async () => {
  const pipeline = harness({}, { initialCatalogHasTarget: true });
  const first = await pipeline.retrieveKnowledge({ brand: 'Mr Brand', question: 'My CZ225ER remote is missing.' });
  assert.equal(first.structuredBroadened, false);
  const recovered = await pipeline.recoverKnowledge(first);
  assert.equal(recovered.structuredBroadened, true);
  assert.ok(pipeline.calls.some(call => Object.keys(call.filters).length === 0));
  assert.deepEqual(recovered.products, [target]);
  assert.equal(recovered.productsTruncated, false);
  assert.ok(!recovered.context.includes('CZ2062'));
  assert.deepEqual(recovered.sources, first.sources);
  assert.equal(recovered.evidenceFingerprint, evidenceFingerprint(recovered));
  assert.notEqual(recovered.evidenceFingerprint, evidenceFingerprint({ ...recovered, products: [neighbor, target] }));
});

for (const [status, options] of [
  ['ambiguous', { exactProducts: [target, { ...target, productId: '225-revision' }] }],
  ['unresolved', { exactHasMore: true }]
]) {
  test(`${status} identity does not discard other catalog candidates`, async () => {
    const pipeline = harness({}, options);
    const rag = await pipeline.retrieveKnowledge({ brand: 'Mr Brand', question: 'My CZ225ER needs support.' });
    assert.equal(rag.productIdentity.status, status);
    assert.deepEqual(rag.products, [neighbor, target]);
    assert.equal(rag.productsTruncated, true);
    assert.deepEqual(rag.errors, []);
  });
}

for (const [name, plan, question] of [
  ['catalog overview', { intent: 'catalog', supportGoal: 'catalog' }, 'Show the product catalog.'],
  ['product selection with requested count', { supportGoal: 'selection', requestedConstraints: ['show 2 models'] }, 'Show 2 heater models.'],
  ['general specification overview', { supportGoal: 'specification' }, 'Tell me about the CZ225ER.'],
  ['warranty comparison', {}, 'Compare the warranties for CZ225ER versus CZ2062.'],
  ['knowledge-plan warranty comparison', { intent: 'knowledge' }, 'Compare the warranties for CZ225ER versus CZ2062.'],
  ['complete list', { mustReturnAll: true }, 'List all models with warranty information.']
]) {
  test(`${name} retains candidate products and truthful partial-list metadata`, async () => {
    const pipeline = harness(plan);
    const rag = await pipeline.retrieveKnowledge({ brand: 'Mr Brand', question });
    assert.equal(rag.productIdentity.status, 'resolved');
    assert.deepEqual(rag.products, [neighbor, target]);
    assert.equal(rag.productsTruncated, true);
    assert.ok(rag.context.includes('CATALOG LIMIT'));
    assert.ok(rag.context.includes('CZ2062'));
    assert.deepEqual(rag.sources.filter(source => source.type === 'product').map(({ label, documentId }) => ({ label, documentId })), [
      { label: 'PRODUCT 1', documentId: 'catalog-206' },
      { label: 'PRODUCT 2', documentId: 'catalog-225' }
    ]);
    assert.deepEqual(rag.plan.requestedConstraints, plan.requestedConstraints || []);
    assert.equal(rag.plan.mustReturnAll, plan.mustReturnAll || false);
  });
}
