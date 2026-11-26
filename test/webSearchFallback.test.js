import assert from 'node:assert/strict';
import test from 'node:test';
process.env.BOT_OFFICIAL_LINK_DOMAINS = 'mrbrands.com,comfortzoneproducts.com,manufacturer.example.com';
import { execFileSync } from 'node:child_process';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';
import { createWebSearch } from '../src/services/rag/webSearch/index.js';
import { createResponseBudget, runWithResponseBudget } from '../src/common/utils/responseBudget/index.js';

const question = 'What is TROPIC BREEZE DRY AIR & FABRIC DEODORIZER?';
const url = 'https://manufacturer.example.com/products/tropic-breeze';
const config = {
  enabled: true, allowedDomains: [], maxUses: 3, timeoutMs: 1000,
  answerReserveMs: 5000, maxTokens: 2048, maxContinuations: 1, maxSources: 8
};
const logger = { log() {}, warn() {} };

function retrieval(overrides = {}) {
  return {
    plan: { intent: 'knowledge', turnType: 'question', semanticQuery: question, filters: {}, requestedConstraints: [] },
    sources: [], products: [], chunks: [], context: '', dynamicEvidenceText: '',
    errors: [], hasResults: false, recoveryAttempted: false,
    ...overrides
  };
}

function message(status, overrides = {}) {
  return {
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({
      status, reply: status === 'answered' ? 'A dry air and fabric deodorizer.' : 'I could not confirm that product detail.',
      sourceLabels: [], pendingQuestion: null, offerAgent: false,
      informationNeeded: status === 'insufficient' ? 'knowledge' : 'none', ...overrides
    }) }]
  };
}

function researchResponse(sourceUrl = url) {
  return {
    stop_reason: 'end_turn',
    content: [
      { type: 'web_search_tool_result', tool_use_id: 'search_1', content: [
        { type: 'web_search_result', url: sourceUrl, title: 'Product information', encrypted_content: 'keep-exactly' }
      ] },
      { type: 'text', text: 'A dry air and fabric deodorizer.', citations: [
        { type: 'web_search_result_location', url: sourceUrl, title: 'Product information', cited_text: 'Dry air and fabric deodorizer.' }
      ] }
    ]
  };
}

function researcher(responses, overrides = {}) {
  const requests = [];
  const client = { messages: { async create(payload, options) {
    requests.push({ payload: structuredClone(payload), options });
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  } } };
  return { search: createWebSearch({ client, model: 'test-model', config: { ...config, ...overrides } }), requests };
}

test('missing RAG evidence falls back after local recovery and keeps sources internal', async () => {
  const order = [];
  const { search } = researcher([researchResponse()]);
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => { order.push('retrieve'); return retrieval(); },
    recoverKnowledge: async rag => { order.push('recover'); return { ...rag, recoveryAttempted: true }; },
    searchWeb: async args => { order.push('web'); return search(args); },
    generateAnswer: async ({ rag }) => {
      order.push(rag.webSearchUsed ? 'web-answer' : 'local-answer');
      return rag.webSearchUsed ? message('answered', { sourceLabels: ['SOURCE 1'] }) : message('insufficient');
    },
    logger
  });
  const result = await pipeline('Example Support', '', question, { detailed: true });
  assert.deepEqual(order, ['retrieve', 'local-answer', 'recover', 'web', 'web-answer']);
  assert.equal(result.status, 'answered');
  assert.equal(result.reply, 'A dry air and fabric deodorizer.');
  assert.deepEqual(result.sourceLabels, ['SOURCE 1']);
  assert.ok(!result.reply.includes(url));
  assert.equal(result.diagnostics.webSearchUsed, true);
});

test('partial local results can be supplemented without source-label collisions or losing cached context', async () => {
  const rag = retrieval({
    hasResults: true, sources: [{ label: 'SOURCE 3', type: 'document' }],
    context: 'Original catalog and document', productEvidenceText: 'cached catalog', dynamicEvidenceText: 'Original document'
  });
  const { search } = researcher([researchResponse()]);
  const expanded = await search({ rag, question });
  assert.equal(expanded.sources.at(-1).label, 'SOURCE 4');
  assert.ok(expanded.context.startsWith(rag.context));
  assert.ok(expanded.dynamicEvidenceText.startsWith(rag.dynamicEvidenceText));
  assert.ok(expanded.dynamicEvidenceText.includes(url));
  assert.equal(expanded.productEvidenceText, 'cached catalog');
  assert.equal(rag.sources.length, 1);
});

for (const status of ['answered', 'clarify', 'out_of_scope', 'conversation', 'invalid-json']) {
  test(`web search does not replace ${status} handling`, async () => {
    let searched = 0;
    const pipeline = createReplyPipeline({
      retrieveKnowledge: async () => retrieval({ hasResults: true, sources: [{ label: 'SOURCE 1' }] }),
      recoverKnowledge: async () => { throw new Error('Unexpected recovery'); },
      searchWeb: async () => { searched += 1; },
      generateAnswer: async () => status === 'invalid-json'
        ? { content: [{ type: 'text', text: 'broken JSON' }] }
        : message(status, status === 'answered' ? { sourceLabels: ['SOURCE 1'] }
          : status === 'clarify' ? { reply: 'Which product model?', pendingQuestion: 'Which product model?', informationNeeded: 'customer' } : {}),
      logger
    });
    const result = await pipeline('Example Support', '', question, { detailed: true });
    assert.equal(searched, 0);
    assert.equal(result.status, status === 'invalid-json' ? 'insufficient' : status);
  });
}

test('a successful local recovery avoids web search', async () => {
  let searched = false;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval(),
    recoverKnowledge: async rag => ({ ...rag, context: 'Recovered evidence', hasResults: true, sources: [{ label: 'SOURCE 1' }] }),
    searchWeb: async () => { searched = true; },
    generateAnswer: async ({ rag }) => rag.hasResults ? message('answered', { sourceLabels: ['SOURCE 1'] }) : message('insufficient'),
    logger
  });
  assert.equal((await pipeline('Example Support', '', question, { detailed: true })).status, 'answered');
  assert.equal(searched, false);
});

test('search outages keep the existing insufficient response without leaking upstream errors', async () => {
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval(),
    recoverKnowledge: async rag => rag,
    searchWeb: async () => { throw new Error('private provider body'); },
    generateAnswer: async () => message('insufficient'), logger
  });
  const result = await pipeline('Example Support', '', question, { detailed: true });
  assert.equal(result.status, 'insufficient');
  assert.equal(result.reply, 'I could not confirm that product detail.');
  assert.ok(!JSON.stringify(result).includes('private provider body'));
});

test('web results also recover a knowledge-store outage', async () => {
  const { search } = researcher([researchResponse()]);
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval({ errors: ['knowledge_store_unavailable'] }),
    recoverKnowledge: async rag => rag, searchWeb: search,
    generateAnswer: async ({ rag }) => rag.webSearchUsed ? message('answered', { sourceLabels: ['SOURCE 1'] }) : message('insufficient'),
    logger
  });
  const result = await pipeline('Example Support', '', question, { detailed: true });
  assert.equal(result.status, 'answered');
  assert.equal(result.reply, 'A dry air and fabric deodorizer.');
  assert.deepEqual(result.sourceLabels, ['SOURCE 1']);
  assert.equal(result.offerAgent, false);
});

test('a requested manual link from web evidence is preserved without an automatic source list', async () => {
  const manualUrl = 'https://manufacturer.example.com/manuals/example-model-100.pdf';
  const { search } = researcher([researchResponse(manualUrl)]);
  const reply = `Here is the [instruction manual](${manualUrl}).`;
  const pipeline = createReplyPipeline({
    retrieveKnowledge: async () => retrieval(),
    recoverKnowledge: async rag => rag,
    searchWeb: search,
    generateAnswer: async ({ rag }) => rag.webSearchUsed
      ? message('answered', { reply, sourceLabels: ['SOURCE 1'] })
      : message('insufficient'), logger
  });
  const result = await pipeline('Mr Brand', '', 'Please give me the Example Model 100 manual.', { detailed: true });
  assert.equal(result.status, 'answered');
  assert.equal(result.reply, reply);
  assert.deepEqual(result.sourceLabels, ['SOURCE 1']);
  assert.ok(!result.reply.includes('Sources:'));
});

test('unrestricted search omits allowed_domains and sends no case/history data', async () => {
  const { search, requests } = researcher([researchResponse()]);
  await search({ rag: retrieval(), question, history: 'Private history', conversationState: { email: 'private@example.com' } });
  assert.equal(Object.hasOwn(requests[0].payload.tools[0], 'allowed_domains'), false);
  assert.ok(!JSON.stringify(requests[0].payload).includes('Private history'));
  assert.ok(!JSON.stringify(requests[0].payload).includes('private@example.com'));
});

test('domain restrictions reach the API and reject lookalike domains and mixed-source findings', async () => {
  for (const sourceUrl of [url, 'https://example.com.evil.test/product', 'javascript:alert(1)']) {
    const { search, requests } = researcher([researchResponse(sourceUrl)], { allowedDomains: ['example.com'] });
    const rag = retrieval();
    const expanded = await search({ rag, question });
    assert.deepEqual(requests[0].payload.tools[0].allowed_domains, ['example.com']);
    assert.equal(expanded.webSearchUsed === true, sourceUrl === url);
  }
  const response = researchResponse();
  response.content[1].citations.push({ type: 'web_search_result_location', url: 'https://other.test/', title: 'Other' });
  const { search } = researcher([response], { allowedDomains: ['example.com'] });
  const rag = retrieval();
  assert.equal(await search({ rag, question }), rag);
});

test('uncited, fabricated, truncated, refused and tool-error responses are not treated as evidence', async () => {
  const fabricated = researchResponse();
  fabricated.content[1].citations[0].url = 'https://fabricated.test/product';
  for (const response of [
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Unsupported claim' }] },
    { ...researchResponse(), stop_reason: 'max_tokens' },
    { ...researchResponse(), stop_reason: 'refusal' },
    { stop_reason: 'end_turn', content: [{ type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } }] },
    fabricated
  ]) {
    const { search } = researcher([response]);
    const rag = retrieval();
    assert.equal(await search({ rag, question }), rag);
  }
});

test('pause_turn resumes with unchanged encrypted content and accepts sources from the preceding request', async () => {
  const first = researchResponse();
  first.stop_reason = 'pause_turn';
  first.content.pop();
  const final = researchResponse();
  final.content.shift();
  const { search, requests } = researcher([first, final]);
  const expanded = await search({ rag: retrieval(), question });
  assert.equal(expanded.webSearchUsed, true);
  assert.deepEqual(requests[1].payload.messages[1], { role: 'assistant', content: first.content });
  const bounded = researcher([first, first]);
  const rag = retrieval();
  assert.equal(await bounded.search({ rag, question }), rag);
  assert.equal(bounded.requests.length, 2);
});

test('disabled or low-budget fallback does not call Claude', async () => {
  const disabled = researcher([], { enabled: false });
  const rag = retrieval();
  assert.equal(await disabled.search({ rag, question }), rag);
  assert.equal(disabled.requests.length, 0);
  const budget = createResponseBudget({ timeoutMs: 5500, reserveMs: 0 });
  const lowBudget = researcher([]);
  try {
    assert.equal(await runWithResponseBudget(budget, () => lowBudget.search({ rag, question })), rag);
    assert.equal(lowBudget.requests.length, 0);
  } finally {
    budget.dispose();
  }
});

test('a search-specific deadline aborts a hanging request', async () => {
  let aborted = false;
  const client = { messages: { create(_payload, { signal }) {
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      aborted = true;
      reject(signal.reason);
    }, { once: true }));
  } } };
  const search = createWebSearch({ client, model: 'test-model', config: { ...config, timeoutMs: 1000 } });
  await assert.rejects(search({ rag: retrieval(), question }), { code: 'WEB_SEARCH_TIMEOUT' });
  assert.equal(aborted, true);
});

test('web-search configuration defaults to unrestricted and normalizes configured domains', () => {
  const moduleUrl = new URL('../src/config/rag/index.js', import.meta.url).href;
  const source = `import { RAG_CONFIG } from ${JSON.stringify(moduleUrl)}; process.stdout.write(JSON.stringify(RAG_CONFIG.webSearch));`;
  function readConfiguration(domains) {
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', source], {
      env: { DOTENV_CONFIG_PATH: '/dev/null', RAG_WEB_SEARCH_ALLOWED_DOMAINS: domains }, encoding: 'utf8'
    }));
  }
  assert.equal(readConfiguration('').enabled, true);
  assert.deepEqual(readConfiguration('').allowedDomains, []);
  assert.deepEqual(readConfiguration(' Example.COM,example.com,docs.example.org ').allowedDomains, ['example.com', 'docs.example.org']);
  for (const invalid of ['https://example.com', '*.example.com', 'example.com/path', 'example.com:443']) {
    assert.throws(() => readConfiguration(invalid), /RAG_WEB_SEARCH_ALLOWED_DOMAINS/);
  }
});
