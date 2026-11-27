import assert from 'node:assert/strict';
import test from 'node:test';
import { loadProductCatalogFile } from '../src/services/knowledge/documents/index.js';
import { buildStructuredProductQuery } from '../src/models/knowledge/queries/index.js';
import { productEvidence, renderProductEvidence, evidenceFingerprint } from '../src/common/rag/evidenceContext/index.js';
import { buildHeuristicQueryPlan } from '../src/common/rag/queryPlan/index.js';
import { resolveProductReference } from '../src/common/rag/productIdentity/index.js';
import { createRetrievalPipeline } from '../src/services/rag/retrievalPipeline/index.js';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';
import { formatCustomerReply } from '../src/common/messaging/replyFormat/index.js';

const linkFields = [
  'documentationUrl', 'supportArticleUrls', 'manualUrls', 'safetyDataSheetUrls',
  'documentUrls', 'documentLinks', 'documentationLinkStatus'
];
const catalogs = await Promise.all(['mr-brand', 'comfort-zone'].map(async brandKey => ({
  brandKey,
  ...await loadProductCatalogFile(new URL(`./fixtures/${brandKey}-products.json`, import.meta.url).pathname)
})));
const clipFan = catalogs[0].products.find(product => product.productId === '123774');
const manualUrl = 'https://support.mrbrands.com/hc/article_attachments/49940639335188';

// Use the actual SQL projection so removing a link field from the query breaks
// the data-path checks even when it remains present in the source catalog.
function projectedProduct(product, brandKey = 'mr-brand') {
  const { query } = buildStructuredProductQuery(brandKey, { productName: product.productId });
  const projection = query.slice(0, query.indexOf(' FROM c '));
  const fields = [...projection.matchAll(/\bc\.([A-Za-z0-9_]+)/g)].map(match => match[1]);
  return Object.fromEntries(fields.filter(field => product[field] !== undefined).map(field => [field, product[field]]));
}

test('both catalogs retain supplied URLs and typed applicability details through SQL and model evidence', () => {
  for (const { brandKey, products } of catalogs) {
    for (const product of products) {
      const evidence = productEvidence(projectedProduct(product, brandKey));
      assert.ok(product.documentationUrl, `${brandKey}/${product.productId} has a documentation URL`);
      for (const field of linkFields) {
        if (product[field] != null && product[field] !== '' && (!Array.isArray(product[field]) || product[field].length)) {
          assert.deepEqual(evidence[field], product[field], `${brandKey}/${product.productId}: ${field}`);
        }
      }
    }
  }
  assert.ok(clipFan.manualUrls.includes(manualUrl));
  assert.equal(resolveProductReference('CZ6C', catalogs[0].products).products[0].productId, '123774');
});

test('compact discovery keeps links, types and revision metadata', () => {
  const product = projectedProduct(clipFan);
  const plan = { intent: 'product_search', supportGoal: 'selection', filters: {}, requestedConstraints: [] };
  const evidence = productEvidence(product, { plan });
  for (const field of ['documentationUrl', 'manualUrls', 'documentLinks']) {
    assert.deepEqual(evidence[field], product[field]);
  }
  const rendered = renderProductEvidence([product, { ...product, productId: '125272' }], { plan });
  assert.ok(rendered.text.includes(manualUrl));
  assert.ok(rendered.text.includes('instruction_manual'));
  assert.ok(rendered.text.includes('123774&125272.pdf'));
});

test('URL changes invalidate evidence reuse and missing URLs stay absent', () => {
  const rag = { products: [clipFan], plan: { intent: 'knowledge' } };
  assert.notEqual(
    evidenceFingerprint(rag),
    evidenceFingerprint({ ...rag, products: [{ ...clipFan, manualUrls: ['https://example.com/revised-manual.pdf'] }] })
  );
  const evidence = productEvidence({ productId: 'no-link', productName: 'Product without public URLs', manualPaths: ['manuals/local.pdf'] });
  for (const field of linkFields) assert.equal(Object.hasOwn(evidence, field), false);
});

for (const question of ['Can I get the CZ6C manual?', 'please give me that URL']) {
  test(`manual reaches the reply pipeline without a matching vector chunk: ${question}`, async () => {
    const history = 'Customer: I have a CZ6C fan, item 123774.\nAssistant: Would you like the manual?';
    const conversationState = { activeRequest: 'I need the CZ6C manual', productReference: 'CZ6C' };
    const pipeline = createRetrievalPipeline({
      config: { compactContext: true },
      createQueryPlan: buildHeuristicQueryPlan,
      embedQuery: async () => [1],
      searchKnowledgeChunks: async () => [],
      getCatalogSummary: async () => ({ categories: [], manufacturers: [] }),
      searchStructuredProducts: async (brandKey, filters) => {
        assert.equal(brandKey, 'mr-brand');
        assert.equal(filters.productName.toLowerCase(), 'cz6c');
        return { products: [projectedProduct(clipFan)], hasMore: false };
      }
    });
    const replyPipeline = createReplyPipeline({
      ...pipeline,
      logger: { log() {} },
      generateAnswer: async ({ rag }) => {
        assert.equal(rag.productIdentity.status, 'resolved');
        assert.equal(rag.chunks.length, 0);
        assert.ok(rag.productEvidenceText.includes(manualUrl));
        assert.ok(rag.context.includes('instruction_manual'));
        assert.ok(rag.sources.some(source => source.label === 'PRODUCT 1'));
        return { content: [{ type: 'text', text: JSON.stringify({
          status: 'answered',
          reply: `Here is your CZ6C manual: [Download manual](${manualUrl}).`,
          sourceLabels: ['PRODUCT 1'],
          pendingQuestion: null,
          offerAgent: false,
          informationNeeded: 'none'
        }) }] };
      }
    });
    const answer = await replyPipeline('mr-brand', history, question, { conversationState, detailed: true });
    assert.equal(answer.status, 'answered');
    assert.equal(answer.offerAgent, false);
    assert.ok(formatCustomerReply(answer.reply).includes(`[Download manual](${manualUrl})`));
  });
}

test('a newly named product overrides the previous model on a URL follow-up', () => {
  const plan = buildHeuristicQueryPlan('give me that URL for model CZ12534', {
    history: 'Customer previously asked about CZ6C.',
    conversationState: { productReference: 'CZ6C' }
  });
  assert.equal(plan.filters.productName, 'cz12534');
});

test('already-published records resolve their explicit model even when model indexes are empty', () => {
  const storedProduct = { ...clipFan, modelIds: [], normalizedModelIds: [] };
  assert.equal(resolveProductReference('CZ6C', [storedProduct]).status, 'resolved');
  assert.equal(resolveProductReference('Please send the CZ6C manual', [storedProduct]).status, 'resolved');
  assert.equal(resolveProductReference('CZ6D', [storedProduct]).status, 'unresolved');
  assert.equal(resolveProductReference('CZ6C', [storedProduct, { ...storedProduct, productId: 'different-item' }]).status, 'ambiguous');
  for (const exactReference of [true, false]) {
    const { query, parameters } = buildStructuredProductQuery('mr-brand', { productName: 'CZ6C' }, 20, 'active-revision', { exactReference });
    assert.ok(query.includes('LOWER(c.specifications.modelSeries) = @productName'));
    assert.equal(parameters.find(parameter => parameter.name === '@productName').value, 'cz6c');
  }
});

test('only a retrieved official link can complete a manual request, with or without valid citations', async () => {
  const rejectedReplies = [
    { text: 'The CZ6C manual is available below.', labels: ['PRODUCT 1'] },
    { text: 'The CZ6C manual is available below.', labels: ['UNKNOWN SOURCE'] },
    { text: 'Here is [the download](https://support.mrbrands.com/files/cz6c-invented.pdf).', labels: ['PRODUCT 1'] },
    { text: 'Here is [the download](https://retailer.example.test/cz6c.pdf).', labels: ['PRODUCT 1'] }
  ];
  const documentText = `[PRODUCT 1] CZ6C instruction manual available at ${manualUrl}`;
  for (const sample of rejectedReplies) {
    let searched = 0;
    const auditCalls = [];
    const rag = {
      plan: { intent: 'knowledge', turnType: 'follow_up', filters: { productName: 'CZ6C' } },
      productIdentity: { status: 'resolved', products: [clipFan] },
      sources: [{ label: 'PRODUCT 1', type: 'product' }], products: [clipFan], chunks: [],
      errors: [], hasResults: true, context: documentText, recoveryAttempted: false
    };
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => structuredClone(rag),
      recoverKnowledge: async () => { throw new Error('A missing verified link should go straight to document lookup'); },
      searchWeb: async ({ rag: previous }) => { searched++; return { ...previous, webSearchUsed: true }; },
      generateAnswer: async ({ rag: evidence }) => ({ content: [{ type: 'text', text: JSON.stringify({
        status: 'answered',
        reply: evidence.webSearchUsed ? `Here is the [CZ6C instruction manual](${manualUrl}).` : sample.text,
        sourceLabels: evidence.webSearchUsed ? ['PRODUCT 1'] : sample.labels
      }) }] }),
      auditAnswer: async ({ previousAnswer }) => {
        auditCalls.push(previousAnswer.deliveredLinks);
        return { content: [{ type: 'text', text: JSON.stringify({ verified: true, reason: 'verified', sourceLabels: ['PRODUCT 1'] }) }] };
      },
      logger: { log() {} }
    });
    const answer = await pipeline('Mr Brand', '', 'Please send the CZ6C manual.', { detailed: true });
    assert.equal(searched, 1, sample.text);
    assert.equal(answer.status, 'answered', sample.text);
    assert.deepEqual(answer.deliveredLinks, [{ text: 'CZ6C instruction manual', uri: manualUrl }]);
    assert.deepEqual(auditCalls, [answer.deliveredLinks]);
  }
});

test('the verifier sees the delivered buttons and can reject a wrong resource within the official domains', async () => {
  const url = clipFan.documentationUrl;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => ({
      plan: { intent: 'knowledge', turnType: 'follow_up', filters: { productName: 'CZ6C' } },
      products: [clipFan], chunks: [], errors: [], hasResults: true, recoveryAttempted: true,
      sources: [{ label: 'PRODUCT 1', type: 'product' }], context: `Product-page-only link for CZ6C at ${url}`
    }),
    generateAnswer: async () => ({ content: [{ type: 'text', text: JSON.stringify({
      status: 'answered', sourceLabels: ['PRODUCT 1'], reply: `Here is the [SDS](${url}).`
    }) }] }),
    auditAnswer: async ({ previousAnswer }) => {
      assert.equal(previousAnswer.requestedDocument, 'safety_data_sheet');
      assert.deepEqual(previousAnswer.deliveredLinks.map(link => link.uri), [url]);
      return { content: [{ type: 'text', text: JSON.stringify({ verified: false, reason: 'insufficient_evidence', sourceLabels: [] }) }] };
    },
    logger: { log() {} }
  });
  const answer = await pipeline('Mr Brand', '', 'Please send the CZ6C safety data sheet.', { detailed: true });
  assert.equal(answer.status, 'insufficient');
  assert.match(answer.reply, /requested safety data sheet/);
  assert.deepEqual(answer.deliveredLinks, []);
  assert.doesNotMatch(answer.reply, /https:\/\//);
});

test('the stored document type catches a catalogued manual presented as an SDS', async () => {
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => ({
      plan: { intent: 'knowledge', turnType: 'follow_up', filters: { productName: 'CZ6C' } },
      productIdentity: { status: 'resolved', products: [clipFan] },
      products: [clipFan], chunks: [], errors: [], hasResults: true, recoveryAttempted: true,
      sources: [{ label: 'PRODUCT 1', type: 'product' }], context: `Instruction manual: ${manualUrl}`
    }),
    generateAnswer: async () => ({ content: [{ type: 'text', text: JSON.stringify({
      status: 'answered', sourceLabels: ['PRODUCT 1'], reply: `Here is the [SDS](${manualUrl}).`
    }) }] }),
    logger: { log() {} }
  });
  const answer = await pipeline('Mr Brand', '', 'Please send the CZ6C safety data sheet.', { detailed: true });
  assert.equal(answer.status, 'insufficient');
  assert.match(answer.reply, /requested safety data sheet/);
  assert.deepEqual(answer.deliveredLinks, []);
});
