import assert from 'node:assert/strict';
import test from 'node:test';
process.env.BOT_OFFICIAL_LINK_DOMAINS = 'mrbrands.com,comfortzoneproducts.com,manufacturer.example.com';
import { resolveDocumentRequest } from '../src/common/rag/documentRequest/index.js';
import { buildHeuristicQueryPlan, normalizeQueryPlan } from '../src/common/rag/queryPlan/index.js';
import { updateConversationState } from '../src/common/messaging/context/index.js';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';
import { customerMessages } from '../src/lib/message/index.js';

const product = 'Comfort Zone CZ499R';
const exposureQuestion = 'How and when am I exposed to the chemicals?';
const history = `User: Re: CZ499R Series Ceramic Heater.\nBot: Product overview.\nUser: Please detail the P65 Warnings regarding the use of this product.\nBot: The supplied warning lists chemicals; it does not describe product-specific exposure pathways.`;
const state = { productReference: product, activeRequest: 'Please detail the P65 Warnings regarding the use of this product.', requestedDocument: 'none' };
const logger = { log() {}, warn() {} };

function plan(question, documentRequest = 'safety_data_sheet') {
  return { intent: 'knowledge', supportGoal: 'specification', turnType: 'follow_up', topicChanged: false,
    semanticQuery: `${product}: ${question}`, requestedConstraints: [], filters: { productName: product },
    documentRequest, requiresProductIdentity: false };
}

function retrieval(question, documentRequest = 'safety_data_sheet', extra = {}) {
  return { plan: plan(question, documentRequest), sources: [{ label: 'SOURCE 1', type: 'document' }],
    products: [], chunks: [], errors: [], hasResults: true, recoveryAttempted: false,
    productIdentity: { status: 'resolved', products: [{ productName: product }] },
    context: 'The supplied warning lists chemicals but does not describe product-specific exposure pathways.', ...extra };
}

function message(status, reply, extra = {}) {
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
    status, reply, sourceLabels: ['SOURCE 1'], pendingQuestion: null, offerAgent: false,
    informationNeeded: status === 'insufficient' ? 'knowledge' : 'none', ...extra
  }) }] };
}

test('the P65 exposure follow-up rejects an unsupported planner document classification', () => {
  for (const requestedDocument of ['none', 'manual', 'safety_data_sheet']) {
    for (const guessedType of ['manual', 'safety_data_sheet', 'document']) {
      const context = { history, conversationState: { ...state, requestedDocument } };
      assert.equal(resolveDocumentRequest(exposureQuestion, plan(exposureQuestion, guessedType), context), 'none');
      const normalized = normalizeQueryPlan(plan(exposureQuestion, guessedType), exposureQuestion, context);
      assert.equal(normalized.documentRequest, 'none');
      assert.ok(normalized.semanticQuery.includes(exposureQuestion));
      assert.ok(normalized.semanticQuery.toLowerCase().includes(product.toLowerCase()));
      assert.ok(!normalized.semanticQuery.includes('Requested document:'));
      assert.equal(normalized.filters.productName, product.toLowerCase());
      assert.equal(normalized.requiresProductIdentity, false);
    }
  }
});

test('rejecting a document classification also removes planner-generated document URL search queries', () => {
  const normalized = normalizeQueryPlan({ ...plan(exposureQuestion, 'safety_data_sheet'),
    semanticQuery: 'Find a public SDS URL for CZ499R', alternativeQueries: ['Find manual download link']
  }, exposureQuestion, { history, conversationState: state });
  assert.equal(normalized.documentRequest, 'none');
  assert.ok(normalized.semanticQuery.includes(exposureQuestion));
  assert.ok(normalized.semanticQuery.toLowerCase().includes(product.toLowerCase()));
  assert.ok(!normalized.semanticQuery.includes('Find a public SDS URL'));
  assert.ok(!normalized.semanticQuery.includes('Requested document:'));
  assert.deepEqual(normalized.alternativeQueries, []);
});

test('asking about document contents does not request a download or public document URL', () => {
  for (const [question, guessedType] of [
    ['What does the manual say about cleaning?', 'manual'],
    ['Explain the SDS exposure controls.', 'safety_data_sheet'],
    ['What does that sheet say about handling?', 'safety_data_sheet'],
    ['What does that sheet say about exposure?', 'safety_data_sheet'],
    ['Can you explain the warning in the manual?', 'manual']
  ]) {
    const context = { history: `${history}\nBot: A safety data sheet is available.`,
      conversationState: { ...state, requestedDocument: 'safety_data_sheet' } };
    assert.equal(resolveDocumentRequest(question, plan(question, guessedType), context), 'none', question);
    assert.equal(normalizeQueryPlan(plan(question, guessedType), question, context).documentRequest, 'none', question);
  }
});

test('document delivery negation is respected while a genuine mixed explanation and delivery request remains a document request', () => {
  const context = { history, conversationState: { ...state, requestedDocument: 'manual' } };
  const negation = 'Do not send me the manual, explain the warning.';
  assert.equal(resolveDocumentRequest(negation, plan(negation, 'manual'), context), 'none');
  assert.equal(normalizeQueryPlan(plan(negation, 'manual'), negation, context).documentRequest, 'none');
  const mixed = 'Explain the warning and send me the manual.';
  assert.equal(resolveDocumentRequest(mixed, {}, context), 'manual');
  assert.equal(normalizeQueryPlan(plan(mixed, 'manual'), mixed, context).documentRequest, 'manual');
});

test('a model correction with a new substantive question does not inherit a stale manual request', () => {
  const previous = { productReference: 'CZ499R', activeRequest: 'Please provide the CZ499R instruction manual.',
    requestedDocument: 'manual', pendingQuestion: 'Which product model do you need the manual for?' };
  const question = 'sorry its CZ225ER what does the warning mean?';
  const normalized = normalizeQueryPlan({ ...plan(question, 'manual'),
    topicChanged: true, requiresProductIdentity: true, filters: { productName: 'CZ499R' }
  }, question, { conversationState: previous });
  assert.equal(normalized.documentRequest, 'none');
  assert.equal(normalized.filters.productName, 'cz225er');
  assert.equal(normalized.requiresProductIdentity, false);
});

test('a bare model response to pending document identity still continues the manual request', () => {
  const previous = { productReference: '', activeRequest: 'Please provide the instruction manual.', requestedDocument: 'manual',
    pendingQuestion: 'Which product model do you need the manual for?' };
  const normalized = normalizeQueryPlan({ intent: 'product_search', topicChanged: true, semanticQuery: 'CZ225ER product overview',
    filters: { productName: 'CZ225ER' }, documentRequest: 'none', requiresProductIdentity: true
  }, 'CZ225ER', { conversationState: previous });
  assert.equal(normalized.documentRequest, 'manual');
  assert.equal(normalized.filters.productName, 'cz225er');
  assert.equal(normalized.requiresProductIdentity, false);
  assert.equal(normalized.topicChanged, false);
});

test('a later generic search cannot resurrect a cleared manual request from the old active request', () => {
  const previous = { ...state, activeRequest: `Please send the instruction manual for ${product}.`, requestedDocument: 'manual' };
  const context = { history, conversationState: previous };
  const safetyPlan = normalizeQueryPlan(plan(exposureQuestion, 'manual'), exposureQuestion, context);
  const next = updateConversationState(previous, exposureQuestion, safetyPlan,
    { status: 'insufficient', informationNeeded: 'knowledge', pendingQuestion: null });
  assert.equal(next.requestedDocument, 'none');
  const nextHistory = `${history}\nUser: ${exposureQuestion}\nBot: Product-specific exposure conditions still need verification.`;
  assert.equal(resolveDocumentRequest('ok then search', {}, { history: nextHistory, conversationState: next }), 'none');
  assert.equal(buildHeuristicQueryPlan('ok then search', { history: nextHistory, conversationState: next }).documentRequest, 'none');
});

test('real requested documents and referential search follow-ups retain their document type', () => {
  for (const [question, type] of [
    ['Can you provide the CZ499R instruction manual?', 'manual'],
    ['Send me the safety data sheet for this product.', 'safety_data_sheet'],
    ['Where can I download the technical data sheet?', 'specification_sheet'],
    ['Please give me the manual link.', 'manual']
  ]) {
    assert.equal(resolveDocumentRequest(question, {}, { history, conversationState: state }), type, question);
  }
  assert.equal(resolveDocumentRequest('ok then search', {}, {
    history: `User: Please send the manual for ${product}.\nBot: A public manual link is not available in the current evidence.`,
    conversationState: { ...state, activeRequest: `Please send the manual for ${product}.`, requestedDocument: 'manual' }
  }), 'manual');
});

test('a safety knowledge gap uses recovery and web research without becoming a document-link request', async () => {
  const order = [];
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => { order.push('retrieve'); return retrieval(exposureQuestion); },
    recoverKnowledge: async rag => {
      order.push('recover');
      assert.equal(rag.plan.documentRequest, 'none');
      return { ...rag, context: `${rag.context}\nAdditional warning text with no confirmed exposure pathway.`, recoveryAttempted: true };
    },
    searchWeb: async ({ rag, question }) => {
      order.push('search');
      assert.equal(question, exposureQuestion);
      assert.equal(rag.plan.documentRequest, 'none');
      return { ...rag, webSearchUsed: true, context: 'Public evidence confirms that the warning alone does not specify exposure conditions.',
        sources: [{ label: 'SOURCE 2', type: 'web' }] };
    },
    generateAnswer: async ({ rag }) => {
      assert.equal(rag.plan.documentRequest, 'none');
      order.push(rag.webSearchUsed ? 'web-answer' : rag.recoveryAttempted ? 'recovery-answer' : 'local-answer');
      return rag.webSearchUsed
        ? message('answered', 'The warning alone does not specify how or when exposure occurs for this product.', { sourceLabels: ['SOURCE 2'] })
        : message('insufficient', 'The warning lists chemicals, but I cannot verify product-specific exposure conditions from it alone.');
    }, logger
  });
  const answer = await pipeline('Mr Brand', history, exposureQuestion, { detailed: true, conversationState: state });
  assert.deepEqual(order, ['retrieve', 'local-answer', 'recover', 'recovery-answer', 'search', 'web-answer']);
  assert.equal(answer.status, 'answered');
  assert.equal(answer.plan.documentRequest, 'none');
  assert.equal(answer.diagnostics.webSearchUsed, true);
  assert.notEqual(answer.reply, customerMessages.documentUnavailable);
});

test('unavailable web research preserves a useful safety explanation and its specific knowledge gap', async () => {
  const partial = 'The warning lists chemicals, but the supplied evidence does not establish where they are present or how normal use could cause exposure.';
  let recoveries = 0;
  let searches = 0;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval(exposureQuestion, 'manual'),
    recoverKnowledge: async rag => { recoveries += 1; return { ...rag, recoveryAttempted: true }; },
    searchWeb: async () => { searches += 1; throw new Error('Simulated research outage'); },
    generateAnswer: async () => message('insufficient', partial), logger
  });
  const answer = await pipeline('Mr Brand', history, exposureQuestion, { detailed: true, conversationState: state });
  assert.equal(recoveries, 1);
  assert.equal(searches, 1);
  assert.equal(answer.status, 'insufficient');
  assert.equal(answer.informationNeeded, 'knowledge');
  assert.equal(answer.reply, partial);
  assert.notEqual(answer.reply, customerMessages.documentUnavailable);
});

test('an actual missing document link does not erase supported partial guidance', async () => {
  const question = `Please provide the instruction manual for ${product}.`;
  const partial = 'The supplied guide describes the product controls. I do not have a verified public instruction-manual URL.';
  let searches = 0;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval(question, 'manual', { context: 'The supplied guide describes the product controls; no public manual URL is supplied.' }),
    recoverKnowledge: async () => { throw new Error('A known missing document link should search directly'); },
    searchWeb: async ({ rag }) => { searches += 1; return { ...rag, webSearchUsed: false }; },
    generateAnswer: async () => message('insufficient', partial), logger
  });
  const answer = await pipeline('Mr Brand', '', question, { detailed: true, conversationState: state });
  assert.equal(searches, 1);
  assert.equal(answer.plan.documentRequest, 'manual');
  assert.equal(answer.status, 'insufficient');
  assert.equal(answer.reply, partial);
  assert.equal(answer.pendingQuestion, null);
});

test('a missing-document clarification retains supported guidance while removing the optional search loop', async () => {
  const question = `Please provide the instruction manual for ${product}.`;
  const guidance = 'The supplied guide describes the product controls.';
  const optionalQuestion = 'Would you like me to search for the manual?';
  let searches = 0;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval(question, 'manual', {
      context: 'The supplied guide describes the product controls; no public manual URL is supplied.'
    }),
    recoverKnowledge: async () => { throw new Error('A known missing document link should search directly'); },
    searchWeb: async () => { searches += 1; throw new Error('Simulated research outage'); },
    generateAnswer: async () => message('clarify', `${guidance} ${optionalQuestion}`,
      { informationNeeded: 'customer', pendingQuestion: optionalQuestion }), logger
  });
  const answer = await pipeline('Mr Brand', '', question, { detailed: true, conversationState: state });
  assert.equal(searches, 1);
  assert.equal(answer.status, 'insufficient');
  assert.equal(answer.informationNeeded, 'knowledge');
  assert.equal(answer.pendingQuestion, null);
  assert.ok(answer.reply.includes(guidance));
  assert.ok(!answer.reply.includes(optionalQuestion));
  assert.equal(answer.diagnostics.answerCalls, 1);
  assert.equal(answer.diagnostics.recoverySkippedReason, 'document_link_missing');
});

test('the actual reply pipeline retains manual intent through identity answers and simple model corrections', async () => {
  const manualUrl = 'https://manufacturer.example.com/manuals/cz225er.pdf';
  for (const [question, previous] of [
    ['CZ225ER', { productReference: '', activeRequest: 'Please provide the instruction manual.', requestedDocument: 'manual',
      pendingQuestion: 'Which product model do you need the manual for?' }],
    ['sorry its CZ225ER', { productReference: 'CZ499R', activeRequest: 'Please provide the CZ499R instruction manual.',
      requestedDocument: 'manual', pendingQuestion: '' }]
  ]) {
    const normalized = normalizeQueryPlan({ intent: 'knowledge', supportGoal: 'specification', turnType: 'new_question',
      topicChanged: true, documentRequest: 'none', filters: { productName: 'CZ225ER' }, requiresProductIdentity: true,
      semanticQuery: 'CZ225ER product overview'
    }, question, { conversationState: previous });
    assert.equal(normalized.documentRequest, 'manual');
    let searches = 0;
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => ({ ...retrieval(question, 'manual'), plan: normalized,
        productIdentity: { status: 'resolved', products: [{ productName: 'Comfort Zone CZ225ER' }] } }),
      recoverKnowledge: async () => { throw new Error('Known manual identity must search for the missing public link directly'); },
      searchWeb: async ({ rag, conversationState }) => {
        searches += 1;
        assert.equal(rag.plan.documentRequest, 'manual');
        assert.equal(conversationState.requestedDocument, 'manual');
        assert.equal(conversationState.productReference, 'cz225er');
        return { ...rag, webSearchUsed: true, context: `Verified instruction manual: ${manualUrl}`,
          sources: [{ label: 'SOURCE 2', type: 'web' }] };
      },
      generateAnswer: async ({ rag }) => {
        assert.equal(rag.plan.documentRequest, 'manual');
        assert.equal(rag.plan.requiresProductIdentity, false);
        return rag.webSearchUsed
          ? message('answered', `Here is the [instruction manual](${manualUrl}).`, { sourceLabels: ['SOURCE 2'] })
          : message('insufficient', 'The supplied evidence does not include a public instruction-manual URL.');
      }, logger
    });
    const answer = await pipeline('Mr Brand', '', question, { detailed: true, conversationState: previous });
    assert.equal(searches, 1, question);
    assert.equal(answer.status, 'answered', question);
    assert.equal(answer.plan.documentRequest, 'manual', question);
    assert.equal(answer.diagnostics.recoverySkippedReason, 'document_link_missing', question);
    assert.ok(answer.reply.includes(manualUrl));
  }
});

test('the actual reply pipeline keeps a model correction with a substantive warning question out of document delivery', async () => {
  const previous = { productReference: 'CZ499R', activeRequest: 'Please provide the CZ499R instruction manual.',
    requestedDocument: 'manual', pendingQuestion: '' };
  const question = 'sorry its CZ225ER what does the warning mean?';
  const normalized = normalizeQueryPlan({ ...plan(question, 'manual'), filters: { productName: 'CZ225ER' },
    topicChanged: true, requiresProductIdentity: true
  }, question, { conversationState: previous });
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => ({ ...retrieval(question, 'manual'), plan: normalized }),
    recoverKnowledge: async () => { throw new Error('A supported warning explanation needs no recovery'); },
    searchWeb: async () => { throw new Error('A supported warning explanation needs no document search'); },
    generateAnswer: async ({ rag, conversationState }) => {
      assert.equal(rag.plan.documentRequest, 'none');
      assert.equal(conversationState.requestedDocument, 'none');
      assert.equal(conversationState.productReference, 'cz225er');
      return message('answered', 'The supplied warning lists chemicals but does not specify product-specific exposure pathways.');
    }, logger
  });
  const answer = await pipeline('Mr Brand', '', question, { detailed: true, conversationState: previous });
  assert.equal(answer.status, 'answered');
  assert.equal(answer.plan.documentRequest, 'none');
});

test('request phrasing around obtaining a document remains delivery intent despite explanatory words', () => {
  for (const question of [
    'How can I get the instruction manual?',
    'How do I get the user guide?',
    'Please send me the manual so I can understand the warning.',
    'send me what you have for the manual'
  ]) {
    assert.equal(resolveDocumentRequest(question, {}, { history, conversationState: state }), 'manual', question);
    assert.equal(normalizeQueryPlan(plan(question, 'manual'), question, { history, conversationState: state }).documentRequest, 'manual', question);
  }
});

test('explicitly declining a manual does not request it in English or Hindi', () => {
  const context = { history, conversationState: { ...state, requestedDocument: 'manual' } };
  for (const question of [
    'No manual please',
    'Not the manual, only operating instructions',
    'Can you give me only the operating instructions, not the manual?',
    'मुझे मैनुअल नहीं चाहिए'
  ]) {
    assert.equal(resolveDocumentRequest(question, plan(question, 'manual'), context), 'none', question);
    assert.equal(normalizeQueryPlan(plan(question, 'manual'), question, context).documentRequest, 'none', question);
  }
  const mixed = 'Send me the SDS, not the manual.';
  assert.equal(resolveDocumentRequest(mixed, plan(mixed, 'manual'), context), 'safety_data_sheet');
  assert.equal(normalizeQueryPlan(plan(mixed, 'manual'), mixed, context).documentRequest, 'safety_data_sheet');
});

test('a true new product question cannot inherit an old product or manual lookup when rejecting a planner document flag', () => {
  const newProduct = 'TROPIC BREEZE DRY AIR & FABRIC DEODORIZER';
  const question = `What is ${newProduct}?`;
  const previous = { productReference: 'CZ499R', activeRequest: 'Please provide the CZ499R instruction manual.',
    requestedDocument: 'manual', pendingQuestion: '' };
  const normalized = normalizeQueryPlan({ intent: 'product_search', supportGoal: 'specification', topicChanged: true,
    turnType: 'new_question', documentRequest: 'manual', requiresProductIdentity: false,
    filters: { productName: newProduct }, semanticQuery: 'Find a public manual download for CZ499R'
  }, question, { history: `${history}\nUser: Please send the CZ499R manual.`, conversationState: previous });
  assert.equal(normalized.documentRequest, 'none');
  assert.equal(normalized.topicChanged, true);
  assert.equal(normalized.filters.productName, newProduct.toLowerCase());
  assert.ok(normalized.semanticQuery.includes(question));
  assert.ok(!/CZ499R/i.test(normalized.semanticQuery));
  assert.ok(!normalized.semanticQuery.includes('Requested document:'));
});
