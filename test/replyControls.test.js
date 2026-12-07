import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';

const question = 'Recommend a product from this manufacturer.';
function rag(overrides = {}) {
  return {
    plan: { intent: 'product_search', supportGoal: 'selection', requiresProductIdentity: false, turnType: 'new_question' },
    productIdentity: { status: 'unresolved' }, sources: [{ label: 'PRODUCT 1', type: 'product' }],
    products: [{ productId: 'example' }], chunks: [], context: 'Partial catalog evidence',
    hasResults: true, errors: [], recoveryAttempted: false, ...overrides
  };
}
function response(overrides = {}) {
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
    status: 'insufficient', reply: 'I could not confirm a product meeting those requirements.',
    sourceLabels: [], pendingQuestion: null, informationNeeded: 'customer', offerAgent: false,
    ...overrides
  }) }] };
}
const logger = { log() {}, warn() {} };
const auditResponse = (verified, reason, sourceLabels = []) => ({
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: JSON.stringify({ verified, reason, sourceLabels }) }]
});

test('a real citation label cannot certify a fact contradicted by its source', async () => {
  const audits = [];
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag({ context: 'The single linked fan has three speeds.' }),
    recoverKnowledge: async prior => ({ ...prior, recoveryAttempted: true }),
    generateAnswer: async ({ rag: evidence }) => response({ status: 'answered',
      reply: evidence.webSearchUsed ? 'The fan has three speeds.' : 'The fan has seven speeds.',
      informationNeeded: 'none', sourceLabels: ['PRODUCT 1'] }),
    async auditAnswer({ previousAnswer, rag: evidence }) {
      audits.push(previousAnswer.reply);
      assert.match(evidence.context, /three speeds/);
      return previousAnswer.reply.includes('seven')
        ? auditResponse(false, 'insufficient_evidence')
        : auditResponse(true, 'verified', ['PRODUCT 1']);
    },
    searchWeb: async ({ rag: prior }) => ({ ...prior, webSearchUsed: true }), logger
  });
  const result = await pipeline('Mr Brand', '', 'How many speeds does model EX100 have?', { detailed: true });
  assert.deepEqual(audits, ['The fan has seven speeds.', 'The fan has three speeds.']);
  assert.equal(result.status, 'answered');
  assert.equal(result.reply, 'The fan has three speeds.');
  assert.equal(result.diagnostics.answerAuditCalls, 2);
});

test('an explicit incorrect speed count for a resolved model fails the structured check', async () => {
  const product = { productId: 'EX100', specifications: { speedCount: 3 } };
  let audits = 0;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag({ productIdentity: { status: 'resolved', products: [product] },
      products: [product], context: 'EX100 has three speed settings.' }),
    recoverKnowledge: async prior => ({ ...prior, recoveryAttempted: true }),
    generateAnswer: async () => response({ status: 'answered', reply: 'It has 7 speed settings.', sourceLabels: ['PRODUCT 1'] }),
    auditAnswer: async () => { audits++; return auditResponse(true, 'verified', ['PRODUCT 1']); }, logger
  });
  const result = await pipeline('Mr Brand', '', 'How many speed settings does EX100 have?', { detailed: true });
  assert.equal(result.status, 'insufficient');
  assert.doesNotMatch(result.reply, /7 speed/);
  assert.deepEqual(result.sourceLabels, []);
  assert.equal(audits, 0);
});

test('conversation and clarification statuses still audit factual claims while a plain greeting passes', async () => {
  for (const status of ['conversation', 'clarify']) {
    for (const claimFree of [false, true]) {
      const cleanText = status === 'clarify' ? 'Which product model do you have?' : 'Hello! How can I help?';
      let audited;
      const pipeline = createReplyPipeline({
        retrieveKnowledge: async () => rag({ context: '', sources: [], hasResults: false, recoveryAttempted: true }),
        generateAnswer: async () => response({ status, reply: claimFree ? cleanText : `Our warranty covers all repairs for five years. ${cleanText}` }),
        async auditAnswer({ previousAnswer }) {
          audited = previousAnswer;
          return claimFree ? auditResponse(true, 'no_factual_claims') : auditResponse(false, 'insufficient_evidence');
        }, logger
      });
      const result = await pipeline('Mr Brand', '', 'I need some help.', { detailed: true });
      assert.equal(audited.status, status);
      // An unverified clarification keeps only its claim-free question instead of dead-ending.
      assert.equal(result.status, claimFree || status === 'clarify' ? status : 'insufficient');
      if (status === 'clarify') assert.equal(result.reply, cleanText);
      assert.doesNotMatch(result.reply, /five years/);
    }
  }
});

test('a verification timeout withholds generated claims without triggering repeated provider calls', async () => {
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag(),
    recoverKnowledge: async () => { throw new Error('Recovery would not fix an audit outage'); },
    searchWeb: async () => { throw new Error('Search would not fix an audit outage'); },
    generateAnswer: async () => response({ status: 'answered', reply: 'Unsupported warranty claim.', sourceLabels: ['PRODUCT 1'] }),
    auditAnswer: async () => { throw new Error('Synthetic verifier timeout'); }, logger
  });
  const result = await pipeline('Mr Brand', '', 'Is this covered?', { detailed: true });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.validationReason, 'answer_audit_unavailable');
  assert.equal(result.diagnostics.answerAuditCalls, 1);
  assert.doesNotMatch(result.reply, /Unsupported warranty claim/);
});

for (const failAfterRecovery of [false, true]) {
  test(`inconsistent knowledge-gap metadata reaches web fallback ${failAfterRecovery ? 'after recovery' : 'on the first answer'}`, async () => {
    const attempts = [];
    let searches = 0;
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => rag(),
      recoverKnowledge: async previous => ({ ...previous, recoveryAttempted: true,
        context: failAfterRecovery ? 'Expanded catalog evidence' : previous.context }),
      searchWeb: async ({ rag: previous }) => {
        searches += 1;
        return { ...previous, webSearchUsed: true, context: 'Applicable web evidence',
          sources: [...previous.sources, { label: 'SOURCE 1', type: 'web' }] };
      },
      generateAnswer: async args => {
        attempts.push(args.repairFormat);
        if (args.rag.webSearchUsed) return response({ status: 'answered', reply: 'Here is a supported recommendation.',
          sourceLabels: ['SOURCE 1'], informationNeeded: 'none' });
        if (failAfterRecovery && !args.rag.recoveryAttempted) return response({ informationNeeded: 'knowledge' });
        return response();
      }, logger
    });
    const result = await pipeline('Mr Brand', '', question, { detailed: true });
    assert.equal(result.status, 'answered');
    assert.equal(result.reply, 'Here is a supported recommendation.');
    assert.equal(searches, 1);
    assert.equal(result.diagnostics.webSearchCalls, 1);
    assert.equal(result.diagnostics.validationReason, null);
    assert.deepEqual(attempts, failAfterRecovery ? [false, false, false] : [false, false]);
  });
}

test('a grounded answer is not rejected by a stray customer-needed field', async () => {
  let calls = 0;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag(),
    generateAnswer: async () => { calls += 1; return response({ status: 'answered',
      reply: 'A supported product description.', sourceLabels: ['PRODUCT 1'] }); }, logger
  });
  const result = await pipeline('Mr Brand', '', question, { detailed: true });
  assert.equal(result.status, 'answered');
  assert.equal(result.informationNeeded, 'none');
  assert.equal(result.pendingQuestion, null);
  assert.equal(calls, 1);
});

test('an explicit clarify response recovers its pending question from the visible reply', async () => {
  const reply = 'Which model do you have?';
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag(),
    generateAnswer: async () => response({ status: 'clarify', reply, informationNeeded: 'knowledge' }),
    recoverKnowledge: async () => { throw new Error('Clarification must not retrieve more documents'); },
    searchWeb: async () => { throw new Error('Clarification must not search the web'); }, logger
  });
  const result = await pipeline('Mr Brand', '', question, { detailed: true });
  assert.equal(result.status, 'clarify');
  assert.equal(result.informationNeeded, 'customer');
  assert.equal(result.pendingQuestion, reply);
  assert.equal(result.diagnostics.answerCalls, 1);
});

test('an insufficient response with an actual supplied customer question remains a clarification', async () => {
  const reply = 'Which model do you have?';
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag(),
    generateAnswer: async () => response({ reply, pendingQuestion: reply }),
    recoverKnowledge: async () => { throw new Error('Unexpected recovery'); },
    searchWeb: async () => { throw new Error('Unexpected research'); }, logger
  });
  const result = await pipeline('Mr Brand', '', question, { detailed: true });
  assert.equal(result.status, 'clarify');
  assert.equal(result.informationNeeded, 'customer');
  assert.equal(result.pendingQuestion, reply);
});

test('metadata normalization never bypasses evidence validation or a malformed JSON contract', async () => {
  for (const invalid of [response({ status: 'answered', sourceLabels: ['SOURCE 999'] }),
    { content: [{ type: 'text', text: '{broken JSON' }] }]) {
    let searched = false;
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => rag(),
      generateAnswer: async () => invalid,
      recoverKnowledge: async () => { throw new Error('Invalid answers must not retrieve extra evidence'); },
      searchWeb: async () => { searched = true; }, logger
    });
    const result = await pipeline('Mr Brand', '', question, { detailed: true });
    assert.equal(result.status, 'insufficient');
    assert.equal(result.diagnostics.recoverySkippedReason, 'answer_contract_failure');
    assert.equal(searched, false);
    assert.ok(result.validationReason);
  }
});

test('an unresolved question after a knowledge-store outage ends with an agent offer, not a dead end', async () => {
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag({ sources: [], products: [], context: '', hasResults: false, errors: ['knowledge_store_unavailable'] }),
    recoverKnowledge: async previous => previous,
    searchWeb: async ({ rag: previous }) => previous,
    generateAnswer: async () => response({ informationNeeded: 'knowledge', offerAgent: true }), logger
  });
  const result = await pipeline('Mr Brand', '', 'My product is not working.', { detailed: true });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.offerAgent, true);
  assert.ok(!result.reply.includes('connect to an agent'));
  assert.equal(result.diagnostics.webSearchCalls, 1);
});

test('supported guidance and a concrete human-service handoff remain available together', async () => {
  const reply = 'The documented next step is qualified service. I can explain the service process, but a technician must perform the repair.';
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag(),
    generateAnswer: async () => response({ status: 'answered', reply, sourceLabels: ['PRODUCT 1'],
      informationNeeded: 'none', offerAgent: true }), logger
  });
  const result = await pipeline('Mr Brand', '', 'I already tried the documented checks and it still fails.', { detailed: true });
  assert.equal(result.status, 'answered');
  assert.equal(result.reply, reply);
  assert.equal(result.offerAgent, true);
  assert.equal(result.pendingQuestion, null);
  assert.equal(result.diagnostics.answerCalls, 1);
});

test('an agent consent question mislabeled clarify becomes a backend offer rather than a product question', async () => {
  const offer = 'Would you like me to connect you with our support team?';
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => rag({ sources: [], products: [], context: '', hasResults: false }),
    generateAnswer: async () => response({ status: 'clarify', reply: offer,
      pendingQuestion: offer, informationNeeded: 'customer' }),
    recoverKnowledge: async () => { throw new Error('Agent consent is not a knowledge gap'); },
    searchWeb: async () => { throw new Error('Agent consent is backend-owned'); }, logger
  });
  const result = await pipeline('Mr Brand', '', 'I need someone to review this request.', { detailed: true });
  assert.equal(result.status, 'conversation');
  assert.equal(result.offerAgent, true);
  assert.equal(result.pendingQuestion, null);
  assert.equal(result.informationNeeded, 'none');
});

test('normalizing an agent-only pending question preserves evidence validation for the remaining answer', async () => {
  const offer = 'Would you like me to connect you with our support team?';
  for (const label of ['PRODUCT 1', 'SOURCE 999']) {
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => rag(),
      generateAnswer: async () => response({ status: 'clarify', reply: `The product has three settings.\n\n${offer}`,
        pendingQuestion: offer, informationNeeded: 'customer', sourceLabels: [label] }), logger
    });
    const result = await pipeline('Mr Brand', '', 'Can someone review this request?', { detailed: true });
    assert.equal(result.status, label === 'PRODUCT 1' ? 'answered' : 'insufficient');
    // Both the verified answer and the withheld one end with the backend agent offer.
    assert.equal(result.offerAgent, true);
    assert.equal(result.pendingQuestion, null);
    if (label === 'SOURCE 999') assert.equal(result.validationReason, 'unknown_source_labels');
  }
});

test('whole-reply clarification metadata cannot hide an agent offer or retain an invisible question', async () => {
  const offer = "If you'd like help, we can connect you with our support team. Let us know how you'd like to proceed.";
  for (const detail of ['', 'When did you purchase it?']) {
    const reply = `The product has three settings.${detail ? `\n\n${detail}` : ''}\n\n${offer}`;
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => rag(),
      generateAnswer: async () => response({ status: 'clarify', reply, pendingQuestion: reply,
        informationNeeded: 'customer', sourceLabels: ['PRODUCT 1'] }), logger
    });
    const result = await pipeline('Mr Brand', '', 'Please help review this issue.', { detailed: true });
    assert.equal(result.status, detail ? 'clarify' : 'answered');
    assert.equal(result.offerAgent, !detail);
    assert.equal(result.pendingQuestion, detail || null);
    assert.ok(!result.reply.includes('we can connect'));
    if (detail) assert.ok(result.reply.includes(result.pendingQuestion));
  }
});
