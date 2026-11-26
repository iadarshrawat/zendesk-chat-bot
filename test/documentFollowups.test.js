import assert from 'node:assert/strict';
import test from 'node:test';
process.env.BOT_OFFICIAL_LINK_DOMAINS = 'mrbrands.com,comfortzoneproducts.com,manufacturer.example.com';
import { buildHeuristicQueryPlan, normalizeQueryPlan } from '../src/common/rag/queryPlan/index.js';
import { resolveDocumentRequest } from '../src/common/rag/documentRequest/index.js';
import { normalizeConversationState, updateConversationState } from '../src/common/messaging/context/index.js';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';

const product = 'TROPIC BREEZE DRY AIR & FABRIC DEODORIZER';
const specUrl = 'https://manufacturer.example.com/tropic-breeze-specification.pdf';
const logger = { log() {}, warn() {} };
function message(status, reply, extra = {}) {
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
    status, reply, sourceLabels: [], informationNeeded: 'customer', pendingQuestion: reply,
    offerAgent: false, ...extra
  }) }] };
}

test('manual and search follow-ups retain the customer-supplied product without requiring its model again', () => {
  let state = updateConversationState({}, product, { topicChanged: true, filters: { productName: product.toLowerCase() } }, { status: 'answered' });
  for (const question of ['can you provide manual', 'okk then search']) {
    const plan = buildHeuristicQueryPlan(question, { history: `User: ${product}`, conversationState: state });
    assert.equal(plan.documentRequest, 'manual');
    assert.equal(plan.filters.productName, product.toLowerCase());
    assert.equal(plan.requiresProductIdentity, false);
    state = updateConversationState(state, question, plan, { status: 'insufficient' });
    assert.equal(state.requestedDocument, 'manual');
  }
});

test('that sheet means the most recently offered specification sheet, not an earlier safety data sheet', () => {
  const state = { activeRequest: product, productReference: product, requestedDocument: 'manual' };
  const history = `User: ${product}\nBot: A safety data sheet is available.\nUser: ok then search\nBot: I found a product specification sheet, but not a full instruction manual. Would you like that sheet?`;
  const question = 'ok then give me that sheet';
  const plan = buildHeuristicQueryPlan(question, { history, conversationState: state });
  assert.equal(plan.documentRequest, 'specification_sheet');
  assert.equal(plan.filters.productName, product.toLowerCase());
  assert.ok(plan.semanticQuery.includes('specification_sheet'));
  assert.ok(!plan.semanticQuery.includes('Requested document: manual'));
  // Even if the planner confuses the sheet types, the explicit recent offer
  // binds the referential request before evidence selection and web research.
  const normalized = normalizeQueryPlan({ ...plan, documentRequest: 'safety_data_sheet' }, question, { history, conversationState: state });
  assert.equal(normalized.documentRequest, 'specification_sheet');
  assert.equal(updateConversationState(state, question, normalized, { status: 'answered' }).requestedDocument, 'specification_sheet');
});

test('known-product document clarifications reach actual web fallback instead of another optional question', async () => {
  const state = { productReference: product, requestedDocument: 'manual' };
  for (const question of ['can you provide manual', 'okk then search']) {
    let searches = 0;
    const plan = buildHeuristicQueryPlan(question, { conversationState: state });
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => ({ plan, sources: [], products: [], chunks: [], errors: [],
        context: 'Partial catalog results with no public manual link', hasResults: true,
        productIdentity: { status: 'unresolved' }, recoveryAttempted: false }),
      recoverKnowledge: async () => { throw new Error('A known missing document link should go directly to web research'); },
      searchWeb: async ({ rag }) => {
        searches += 1;
        return { ...rag, webSearchUsed: true, sources: [{ label: 'SOURCE 1', type: 'web' }], context: specUrl };
      },
      generateAnswer: async ({ rag }) => rag.webSearchUsed
        ? message('answered', `A full manual was not verified. Here is the [product specification sheet](${specUrl}).`,
          { sourceLabels: ['SOURCE 1'], informationNeeded: 'none', pendingQuestion: null })
        : message('clarify', 'Would you like me to search for the manual or help with usage?'),
      logger
    });
    const answer = await pipeline('Mr Brand', '', question, { detailed: true, conversationState: state });
    assert.equal(searches, 1);
    assert.equal(answer.status, 'answered');
    assert.equal(answer.diagnostics.recoverySkippedReason, 'document_link_missing');
    assert.ok(answer.reply.includes(`[product specification sheet](${specUrl})`));
    assert.ok(!answer.reply.includes('Sources:'));
  }
});

test('a document request without an identified product still asks the needed customer question', async () => {
  let searches = 0;
  const question = 'Can you provide a manual?';
  const plan = buildHeuristicQueryPlan(question);
  assert.equal(plan.requiresProductIdentity, true);
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => ({ plan, sources: [], products: [], chunks: [], errors: [], hasResults: false,
      context: '', productIdentity: { status: 'unresolved' } }),
    generateAnswer: async () => message('clarify', 'Which product or model do you have?'),
    searchWeb: async () => { searches += 1; }, logger
  });
  assert.equal((await pipeline('Mr Brand', '', question, { detailed: true })).status, 'clarify');
  assert.equal(searches, 0);
});

test('a new product topic clears old document memory, and old saved JSON remains compatible', () => {
  const previous = { productReference: product, requestedDocument: 'manual' };
  const next = updateConversationState(previous, 'Example pedestal fan', {
    topicChanged: true, documentRequest: 'none', filters: { productName: 'Example pedestal fan' }
  }, { status: 'answered' });
  assert.equal(next.requestedDocument, 'none');
  assert.equal(next.productReference, 'Example pedestal fan');
  assert.equal(resolveDocumentRequest('ok then search', { topicChanged: true }, { conversationState: previous }), 'none');
  assert.equal(normalizeConversationState({ activeRequest: 'Legacy case' }).requestedDocument, 'none');
});
