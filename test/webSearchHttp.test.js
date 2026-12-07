import assert from 'node:assert/strict';
import test from 'node:test';
process.env.BOT_OFFICIAL_LINK_DOMAINS = 'mrbrands.com,comfortzoneproducts.com,manufacturer.example.com';
import { registerHooks } from 'node:module';

const baseUrl = process.env.WEB_SEARCH_SIM_BASE_URL;
test('production reply pipeline through Claude SDK against HTTP simulation', { skip: !baseUrl }, async t => {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname), 'Simulation must use a local server');
  process.env.ANTHROPIC_API_KEY = 'simulation-only-key';
  process.env.ANTHROPIC_BASE_URL = baseUrl;
  process.env.CLAUDE_MODEL = 'claude-sonnet-5';
  process.env.RAG_WEB_SEARCH_ENABLED = 'true';
  process.env.RAG_WEB_SEARCH_ALLOWED_DOMAINS = '';
  globalThis.webHttpFixture = { recoveries: 0 };
  const retrievalUrl = new URL('../src/services/rag/retrieval/index.js', import.meta.url).href;
  const queryPlanUrl = new URL('../src/common/rag/queryPlan/index.js', import.meta.url).href;
  const hooks = registerHooks({ load(url, context, nextLoad) {
    if (url !== retrievalUrl) return nextLoad(url, context);
    return { format: 'module', shortCircuit: true, source: `
      import { normalizeQueryPlan } from ${JSON.stringify(queryPlanUrl)};
      export async function retrieveKnowledge({ question, conversationState }) {
        const exposure = question.includes('scenario:exposure-content');
        const local = exposure || /scenario:(?:local-success|answer-stray-customer|wrong-fact|audit-unavailable|missing-manual-button|wrong-manual-type)/.test(question);
        const localEvidence = question.includes('scenario:wrong-fact') ? 'The Example Model 100 fan has three speeds.'
          : question.includes('scenario:wrong-manual-type') ? 'This is a product page only, with no manual: https://manufacturer.example.com/products/tropic-breeze'
          : question.includes('scenario:missing-manual-button') ? 'Example Model 100 manual: https://manufacturer.example.com/manuals/example-model-100.pdf'
          : 'Example product: a dry air and fabric deodorizer.';
        return {
          plan: exposure ? normalizeQueryPlan({ intent: 'knowledge', turnType: 'follow_up',
            semanticQuery: 'Find a public SDS URL for CZ499R', documentRequest: 'safety_data_sheet',
            filters: { productName: 'CZ499R' } }, question, { conversationState })
            : { intent: 'knowledge', turnType: question.includes('scenario:conversation-claim') ? 'conversation' : 'question',
              semanticQuery: question, filters: {}, requestedConstraints: [] },
          sources: local ? [{ label: 'SOURCE 1', type: 'document', sourceName: 'Local document' }] : [],
          context: exposure ? 'Synthetic warning: chemical names are listed, but product-specific exposure conditions are not described.'
            : local ? localEvidence : '', dynamicEvidenceText: '',
          products: [], chunks: [], errors: [], hasResults: local, recoveryAttempted: false
        };
      }
      export async function recoverKnowledge(rag) {
        globalThis.webHttpFixture.recoveries += 1;
        return { ...rag, recoveryAttempted: true,
          context: rag.plan.semanticQuery.includes('scenario:recovery-missing-pending') ? 'Expanded local evidence' : rag.context };
      }
    ` };
  } });
  const { generateReplyWithClaude } = await import('../src/services/rag/replies/index.js');
  const { RAG_CONFIG } = await import('../src/config/rag/index.js');
  t.after(() => { hooks.deregister(); delete globalThis.webHttpFixture; });
  const control = new URL(`${baseUrl.replace(/\/$/, '')}/__requests`);
  async function run(scenario, question = 'Tell me about TROPIC BREEZE DRY AIR & FABRIC DEODORIZER.', options = {}) {
    await fetch(new URL(`${baseUrl.replace(/\/$/, '')}/__reset`), { method: 'POST' });
    const result = await generateReplyWithClaude('Mr Brand', 'Private customer conversation',
      `${question} scenario:${scenario}`, { detailed: true, ...options });
    const requests = await (await fetch(control)).json();
    return { result, requests, searches: requests.filter(request => request.research), audits: requests.filter(request => request.audit) };
  }
  await t.test('RAG miss performs real SDK search and keeps sources out of the customer reply', async () => {
    const { result, requests, searches, audits } = await run('success');
    assert.equal(result.status, 'answered');
    assert.equal(result.reply, 'Example product: a dry air and fabric deodorizer.');
    assert.deepEqual(result.sourceLabels, ['SOURCE 1']);
    assert.ok(!result.reply.includes('https://'));
    assert.equal(requests.length, 5);
    assert.equal(audits.length, 2);
    assert.equal(searches.length, 1);
    assert.equal(Object.hasOwn(searches[0].body.tools[0], 'allowed_domains'), false);
    assert.ok(!JSON.stringify(searches[0].body).includes('Private customer conversation'));
    const answerRequest = requests.filter(request => !request.research && !request.audit).at(-1);
    const answerContext = JSON.parse(answerRequest.body.messages[0].content);
    assert.ok(answerContext.retrieval.evidence.includes('PUBLIC WEB RESEARCH'));
    assert.deepEqual(answerContext.retrieval.allowedSourceLabels, ['SOURCE 1']);
    assert.ok(answerRequest.body.system[0].text.includes('more than ten product/manufacturer brands'));
    assert.ok(answerRequest.body.system[0].text.includes('Do not add a Sources/References section'));
  });
  await t.test('requested manuals still return the applicable public document link', async () => {
    const { result, searches, audits } = await run('manual', 'Please give me the Example Model 100 manual.');
    assert.equal(result.status, 'answered');
    assert.equal(searches.length, 1);
    assert.equal(result.reply, 'Here is the [instruction manual](https://manufacturer.example.com/manuals/example-model-100.pdf).');
    const verification = JSON.parse(audits.at(-1).body.messages[0].content);
    assert.equal(verification.requestedDocument, 'manual');
    assert.deepEqual(verification.linkButtons, result.deliveredLinks);
    assert.ok(!result.reply.includes('Sources:'));
  });
  await t.test('an exposure follow-up researches the actual question instead of an invented document request', async () => {
    const before = globalThis.webHttpFixture.recoveries;
    const { result, requests, searches } = await run('exposure-content', 'How and when am I exposed to the chemicals?', {
      conversationState: { productReference: 'CZ499R', requestedDocument: 'none', activeRequest: 'Please detail the P65 warnings.' }
    });
    assert.equal(globalThis.webHttpFixture.recoveries, before + 1);
    assert.equal(result.status, 'answered');
    assert.equal(result.plan.documentRequest, 'none');
    assert.equal(result.diagnostics.plannerDocumentRequest, 'safety_data_sheet');
    assert.equal(searches.length, 1);
    const research = JSON.parse(searches[0].body.messages[0].content);
    assert.equal(research.requestedDocument, 'none');
    assert.ok(research.resolvedQuestion.includes('How and when am I exposed to the chemicals?'));
    assert.ok(!research.resolvedQuestion.includes('Find a public SDS URL'));
    assert.equal(requests.length, 5);
    assert.equal(result.reply, 'The supplied warning does not establish product-specific exposure conditions.');
    assert.ok(!result.reply.includes('requested document'));
  });
  await t.test('a manual clarification loop becomes a real lookup for the product already supplied', async () => {
    const productReference = 'Example Model 100';
    const { result, searches, requests } = await run('manual-clarify-loop', 'can you provide manual', {
      conversationState: { productReference, requestedDocument: 'manual' }
    });
    assert.equal(result.status, 'answered');
    assert.equal(searches.length, 1);
    assert.equal(requests.length, 5);
    assert.equal(result.pendingQuestion, null);
    assert.ok(result.reply.includes('[instruction manual]('));
    const research = JSON.parse(searches[0].body.messages[0].content);
    assert.equal(research.requestedDocument, 'manual');
    assert.equal(research.productReference, productReference);
  });
  await t.test('local success and required customer clarification avoid research', async () => {
    for (const scenario of ['local-success', 'clarify']) {
      const { searches, requests, result } = await run(scenario);
      assert.equal(searches.length, 0);
      assert.equal(requests.length, 2);
      assert.equal(result.status, scenario === 'clarify' ? 'clarify' : 'answered');
    }
  });
  await t.test('inconsistent customer-needed flags do not block knowledge recovery or cause extra repair requests', async () => {
    for (const scenario of ['missing-pending', 'recovery-missing-pending']) {
      const { result, requests, searches } = await run(scenario);
      assert.equal(result.status, 'answered');
      assert.equal(searches.length, 1);
      assert.equal(result.diagnostics.webSearchUsed, true);
      assert.equal(requests.length, scenario === 'missing-pending' ? 5 : 7);
      assert.ok(requests.every(request => request.body.messages.length === 1));
    }
  });
  await t.test('grounded answers and explicit clarifications normalize stray control metadata locally', async () => {
    const answered = await run('answer-stray-customer');
    assert.equal(answered.result.status, 'answered');
    assert.equal(answered.result.informationNeeded, 'none');
    assert.equal(answered.requests.length, 2);
    const clarified = await run('clarify-missing-pending');
    assert.equal(clarified.result.status, 'clarify');
    assert.equal(clarified.result.pendingQuestion, clarified.result.reply);
    assert.equal(clarified.requests.length, 2);
  });
  await t.test('HTTP 429 and HTTP 200 tool errors/empty results preserve the existing fallback', async () => {
    for (const scenario of ['rate-limit', 'tool-error', 'no-results']) {
      const { result, requests, searches } = await run(scenario);
      assert.equal(result.status, 'insufficient');
      assert.equal(searches.length, 1);
      assert.equal(requests.length, 3);
      assert.ok(!result.reply.includes('Sources:'));
    }
  });
  await t.test('pause_turn preserves encrypted results across the SDK serialization boundary', async () => {
    const { result, searches } = await run('pause');
    assert.equal(result.status, 'answered');
    assert.equal(searches.length, 2);
    assert.equal(searches[1].body.messages[1].content[1].content[0].encrypted_content, 'unchanged-search-content');
  });
  await t.test('domain allowlist is sent on the wire and rejects a disallowed returned source', async () => {
    RAG_CONFIG.webSearch.allowedDomains = ['example.com'];
    assert.equal((await run('success')).result.status, 'answered');
    RAG_CONFIG.webSearch.allowedDomains = ['other.example'];
    const { result, searches } = await run('success');
    assert.deepEqual(searches[0].body.tools[0].allowed_domains, ['other.example']);
    assert.equal(result.status, 'insufficient');
    assert.ok(!result.reply.includes('manufacturer.example.com'));
    RAG_CONFIG.webSearch.allowedDomains = [];
  });
  await t.test('a citation with the wrong fact is rejected before the corrected answer is sent', async () => {
    const { result, searches, audits } = await run('wrong-fact', 'How many speeds does the Example Model 100 fan have?');
    assert.equal(searches.length, 1);
    assert.equal(audits.length, 2);
    const wrongAnswer = JSON.parse(audits[0].body.messages[0].content);
    assert.match(wrongAnswer.previousReply, /seven speeds/);
    assert.match(wrongAnswer.evidence, /three speeds/);
    assert.deepEqual(wrongAnswer.previouslyAcceptedLabels, ['SOURCE 1']);
    assert.equal(result.reply, 'The fan has three speeds.');
  });
  await t.test('an unsupported conversation claim and an unavailable verifier both fall back safely', async () => {
    for (const [scenario, question] of [['conversation-claim', 'Hello.'], ['audit-unavailable', 'Tell me about this item.']]) {
      const { result, searches, audits } = await run(scenario, question);
      assert.equal(result.status, 'insufficient');
      assert.equal(searches.length, 0);
      assert.equal(audits.length, 1);
      assert.doesNotMatch(result.reply, /covers all repairs|deodorizer/);
      if (scenario === 'audit-unavailable') assert.equal(result.validationReason, 'answer_audit_unavailable');
    }
  });
  await t.test('a missing button or a product page masquerading as a manual triggers focused document recovery', async () => {
    for (const scenario of ['missing-manual-button', 'wrong-manual-type']) {
      const { result, searches, audits } = await run(scenario, 'Please send the Example Model 100 manual.');
      assert.equal(result.status, 'answered');
      assert.equal(searches.length, 1);
      assert.equal(audits.length, scenario === 'missing-manual-button' ? 1 : 2);
      const verification = JSON.parse(audits.at(-1).body.messages[0].content);
      assert.equal(verification.requestedDocument, 'manual');
      assert.deepEqual(verification.linkButtons.map(button => button.uri), ['https://manufacturer.example.com/manuals/example-model-100.pdf']);
      assert.doesNotMatch(result.reply, /products\/tropic-breeze/);
    }
  });
});
