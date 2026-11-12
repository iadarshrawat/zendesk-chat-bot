import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createResponseBudget, runWithResponseBudget } from '../src/common/utils/responseBudget/index.js';
import { safeErrorMetadata } from '../src/common/utils/timingLogger/index.js';

// Keep the real deadline wrappers, SQL cancellation and messaging functions.
// Substitute only the SQL pool and HTTP-client boundary; no external I/O occurs.
const fixture = { pool: null, mode: 'success', signals: [], posts: [] };
globalThis.operationTimeoutFixture = fixture;
const mocks = new Map([
  [new URL('../src/loaders/database/sql/index.js', import.meta.url).href,
    'export function getPool() { return globalThis.operationTimeoutFixture.pool; }'],
  [new URL('../src/api/sunshine/client/index.js', import.meta.url).href, `
    function request(options) {
      const fixture = globalThis.operationTimeoutFixture;
      fixture.signals.push(options?.signal);
      if (fixture.mode === 'hang') return new Promise(() => {});
      return Promise.resolve({ status: 200, data: { messages: [
        { id: 'previous', author: { type: 'user' }, content: { text: 'Previous question' } },
        { id: 'current', author: { type: 'user' }, content: { text: 'Current question' } }
      ] } });
    }
    export function createSunshineClient() {
      return {
        get(url, options) { return request(options); },
        post(url, payload, options) {
          globalThis.operationTimeoutFixture.posts.push({ url, payload });
          return request(options);
        }
      };
    }
  `]
]);
const hooks = registerHooks({ load(url, context, nextLoad) {
  return mocks.has(url) ? { format: 'module', shortCircuit: true, source: mocks.get(url) } : nextLoad(url, context);
} });
const { loadConversationState } = await import('../src/models/conversationState/index.js');
const { loadHandoff } = await import('../src/models/handoff/index.js');
const { getConversationHistory, sendTypingIndicator, sendSunshineMessage } = await import('../src/services/messaging/messages/index.js');
const { RAG_CONFIG } = await import('../src/config/rag/index.js');
test.after(() => { hooks.deregister(); delete globalThis.operationTimeoutFixture; });

function hangingPool() {
  const state = { calls: 0, cancellations: 0 };
  state.request = () => {
    let rejectQuery;
    return {
      input() { return this; },
      query() { state.calls += 1; return new Promise((_resolve, reject) => { rejectQuery = reject; }); },
      cancel() { state.cancellations += 1; rejectQuery?.(Object.assign(new Error('Driver query cancelled'), { code: 'ECANCEL' })); }
    };
  };
  return state;
}

async function withBudget(operation, timeoutMs = 5000) {
  const budget = createResponseBudget({ timeoutMs, reserveMs: 0 });
  try {
    return await runWithResponseBudget(budget, () => operation(budget));
  } finally {
    budget.dispose();
  }
}

test('a short state-read timeout cancels SQL and permits a reply without claiming the whole turn expired', async () => {
  const previous = RAG_CONFIG.conversation.stateTimeoutMs;
  RAG_CONFIG.conversation.stateTimeoutMs = 20;
  const db = hangingPool();
  try {
    await withBudget(async budget => {
      const state = await loadConversationState('test-conversation', { db });
      assert.equal(state.activeRequest, '');
      assert.equal(db.calls, 1);
      assert.equal(db.cancellations, 1);
      assert.equal(budget.signal.aborted, false);
      assert.ok(budget.remaining() > 0);
    });
  } finally {
    RAG_CONFIG.conversation.stateTimeoutMs = previous;
  }
});

test('a handoff read timeout rejects with its own stage and never becomes an empty workflow', async () => {
  const previous = RAG_CONFIG.conversation.handoffStateTimeoutMs;
  RAG_CONFIG.conversation.handoffStateTimeoutMs = 20;
  fixture.pool = hangingPool();
  try {
    await withBudget(async budget => {
      await assert.rejects(loadHandoff('test-conversation', 'test-user'), error => {
        assert.equal(error.code, 'MSSQL_HANDOFF_READ_TIMEOUT');
        assert.equal(error.timeoutStage, 'mssql.handoff_load');
        assert.equal(error.name, 'OperationDeadlineError');
        assert.deepEqual(safeErrorMetadata(error), {
          errorName: 'OperationDeadlineError', errorCode: 'MSSQL_HANDOFF_READ_TIMEOUT', timeoutStage: 'mssql.handoff_load'
        });
        return true;
      });
      assert.equal(fixture.pool.cancellations, 1);
      assert.equal(budget.signal.aborted, false);
    });
  } finally {
    RAG_CONFIG.conversation.handoffStateTimeoutMs = previous;
  }
});

test('the actual hard deadline still aborts SQL state and handoff reads', async () => {
  for (const read of [() => loadConversationState('test-conversation', { db: fixture.pool }),
    () => loadHandoff('test-conversation', 'test-user')]) {
    fixture.pool = hangingPool();
    await withBudget(async budget => {
      await assert.rejects(read(), { code: 'BOT_RESPONSE_TIMEOUT', timeoutStage: 'response.hard_deadline' });
      assert.equal(budget.signal.aborted, true);
      assert.equal(fixture.pool.cancellations, 1);
    }, 20);
  }
});

test('history and typing stage timeouts are best effort and do not expire the response budget', async () => {
  const previousHistoryTimeout = RAG_CONFIG.conversation.historyTimeoutMs;
  const previousApp = process.env.SUNSHINE_APP_ID;
  RAG_CONFIG.conversation.historyTimeoutMs = 20;
  process.env.SUNSHINE_APP_ID = 'simulation-app';
  fixture.mode = 'hang';
  fixture.signals = [];
  try {
    await withBudget(async budget => {
      assert.equal(await getConversationHistory('test-conversation'), '');
      assert.equal(await sendTypingIndicator('test-conversation', 'start', null, { timeoutMs: 20, signal: budget.signal }), null);
      assert.equal(budget.signal.aborted, false);
      assert.equal(fixture.signals.length, 2);
      assert.equal(fixture.signals[0].reason.code, 'SUNSHINE_HISTORY_TIMEOUT');
      assert.equal(fixture.signals[0].reason.timeoutStage, 'sunshine.history');
      assert.equal(fixture.signals[1].reason.code, 'SUNSHINE_TYPING_TIMEOUT');
      assert.equal(fixture.signals[1].reason.timeoutStage, 'sunshine.typing_start');
    });
  } finally {
    RAG_CONFIG.conversation.historyTimeoutMs = previousHistoryTimeout;
    if (previousApp == null) delete process.env.SUNSHINE_APP_ID; else process.env.SUNSHINE_APP_ID = previousApp;
    fixture.mode = 'success';
  }
});

test('history does not swallow an expired overall customer-turn deadline', async () => {
  fixture.mode = 'hang';
  try {
    await withBudget(async () => {
      await assert.rejects(getConversationHistory('test-conversation'), { code: 'BOT_RESPONSE_TIMEOUT' });
    }, 20);
  } finally {
    fixture.mode = 'success';
  }
});

test('normal history filtering and customer-message delivery still work', async () => {
  const previousApp = process.env.SUNSHINE_APP_ID;
  process.env.SUNSHINE_APP_ID = 'simulation-app';
  fixture.mode = 'success';
  fixture.posts = [];
  try {
    await withBudget(async budget => {
      assert.equal(await getConversationHistory('test-conversation', { beforeMessageId: 'current' }), 'User: Previous question');
      const result = await sendSunshineMessage('test-conversation', 'A verified answer.', { timeoutMs: 100, signal: budget.signal });
      assert.ok(result.messages);
      assert.equal(fixture.posts[0].payload.content.markdownText, 'A verified answer.');
    });
  } finally {
    if (previousApp == null) delete process.env.SUNSHINE_APP_ID; else process.env.SUNSHINE_APP_ID = previousApp;
  }
});
