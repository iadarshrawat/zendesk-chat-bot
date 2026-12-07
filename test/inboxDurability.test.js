import assert from 'node:assert/strict';
import { once } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';

process.env.SUNSHINE_APP_ID = 'synthetic-inbox-app';
process.env.SUNSHINE_WEBHOOK_SECRET = 'synthetic-local-webhook-key';
process.env.REPORT_API_KEY = 'synthetic-local-report-key';
process.env.BOT_BURST_SETTLE_MS = '0';

// Shared transaction double. The production SQL statements, parameters, worker
// orchestration and HTTP handlers still run through their normal entry points.
function sharedDatabase() {
  const rows = new Map();
  const calls = [];
  const links = new Map();
  let now = Date.now();
  let sequence = 0;
  const db = {
    rows, calls, links,
    advance(ms) { now += ms; },
    async execute(_pool, statement, params, options) {
      const stage = options.stage.replace(/^mssql\./, '');
      calls.push(stage);
      if (stage === 'inbox_enqueue') {
        assert.match(statement, /BEGIN TRANSACTION;[\s\S]+sp_getapplock[\s\S]+ORDER BY ordinal;[\s\S]+COMMIT TRANSACTION;/);
        assert.match(statement, /OPENJSON\(@batch\)/);
        await db.beforeCommit?.();
        const incoming = JSON.parse(params.batch).filter(item => !rows.has(item.id));
        const active = [...rows.values()].filter(row => ['pending', 'processing'].includes(row.status)).length;
        if (incoming.length && active + incoming.length > params.capacity) {
          throw Object.assign(new Error('Synthetic inbox capacity'), { number: 51011 });
        }
        for (const item of incoming) {
          rows.set(item.id, {
            sequence_id: ++sequence, event_id: item.id, conversation_id: item.conversationId, event_type: item.type,
            payload_json: JSON.stringify(item.event), attempts: 0, status: 'pending', available_at: now,
            locked_by: null, lease_until: null, delivery_started: false, created_at: new Date(now)
          });
        }
        await db.afterCommit?.();
        return { recordset: [{ accepted: incoming.length }] };
      }
      if (stage === 'inbox_claim') {
        assert.match(statement, /sp_getapplock[\s\S]+lease_until <= @now[\s\S]+earlier\.conversation_id = job\.conversation_id[\s\S]+ORDER BY job\.sequence_id/);
        for (const row of rows.values()) {
          if (row.status !== 'processing' || row.lease_until > now) continue;
          if (row.delivery_started || row.attempts >= params.maxAttempts) {
            row.status = row.delivery_started ? 'delivery_uncertain' : 'failed';
            row.payload_json = row.lease_until = row.locked_by = null;
          }
        }
        const active = [...rows.values()].filter(row => ['pending', 'processing'].includes(row.status));
        const next = active.find((row, index) => (
          (row.status === 'pending' ? row.available_at <= now : row.lease_until <= now) &&
          !active.slice(0, index).some(earlier => earlier.conversation_id === row.conversation_id)
        ));
        if (!next) return { recordset: [] };
        Object.assign(next, { status: 'processing', locked_by: params.workerId, attempts: next.attempts + 1,
          lease_until: now + params.lease, delivery_started: false });
        const { sequence_id, event_id, event_type, conversation_id, payload_json, attempts, created_at } = next;
        return { recordset: [{ sequence_id, event_id, event_type, conversation_id, payload_json, attempts, created_at }] };
      }
      if (stage === 'inbox_newer') {
        assert.match(statement, /conversation_id = @conversationId AND sequence_id > @sequenceId/);
        const newer = [...rows.values()].some(row => row.conversation_id === params.conversationId &&
          row.sequence_id > params.sequenceId && row.event_type === 'conversation:message' &&
          ['pending', 'processing'].includes(row.status));
        return { recordset: newer ? [{ newer: 1 }] : [] };
      }
      if (stage === 'inbox_snapshot') {
        const counts = new Map();
        for (const row of rows.values()) counts.set(row.status, (counts.get(row.status) || 0) + 1);
        return { recordset: [...counts].map(([status, count]) => ({ status, count })) };
      }
      if (stage === 'link_delivery_save') {
        links.set(params.messageId, JSON.parse(params.links));
        return { recordset: [] };
      }
      assert.match(statement, /locked_by = @workerId[\s\S]+attempts = @attempts AND lease_until > SYSUTCDATETIME\(\)/);
      const row = rows.get(params.id);
      if (row?.status !== 'processing' || row.locked_by !== params.workerId ||
        row.attempts !== params.attempts || row.lease_until <= now) return { recordset: [] };
      if (stage === 'inbox_fence') {
        row.delivery_started = true;
      } else if (stage === 'inbox_renew') {
        row.lease_until = now + params.lease;
      } else if (stage === 'inbox_finish') {
        row.status = params.status;
        row.locked_by = row.lease_until = null;
        row.available_at = now + params.delay * 1000;
        if (row.status !== 'pending') row.payload_json = null;
        else row.delivery_started = false;
      } else {
        assert.fail(`Unexpected SQL stage ${stage}`);
      }
      return { recordset: [{ event_id: row.event_id, status: row.status }] };
    }
  };
  return db;
}

const fixture = { db: sharedDatabase(), posts: [] };
globalThis.inboxDurabilityFixture = fixture;
const messagesModule = new URL('../src/services/messaging/messages/index.js', import.meta.url).href;
const mocks = new Map([
  ['../src/loaders/database/sql/index.js', `
    export function getPool() { return globalThis.inboxDurabilityFixture.db; }
    export async function checkDatabaseConnection() { return true; }
  `],
  ['../src/common/utils/boundedSql/index.js', `
    export async function executeBoundedSql(...args) { return globalThis.inboxDurabilityFixture.db.execute(...args); }
  `],
  ['../src/api/sunshine/client/index.js', `
    export function createSunshineClient() {
      return { async post(url, payload) {
        const f = globalThis.inboxDurabilityFixture;
        f.db.calls.push('sunshine_post');
        if (f.rejectPost) throw Object.assign(new Error('Synthetic rate limit'), { response: { status: 429 } });
        f.posts.push({ url, payload });
        return { status: 201, data: { messages: [{ id: 'synthetic-reply-' + f.posts.length }] } };
      } };
    }
  `],
  ['../src/services/messaging/dispatch/index.js', `
    import { sendSunshineMessage } from ${JSON.stringify(messagesModule)};
    export async function processMessageEvent(event) {
      const f = globalThis.inboxDurabilityFixture;
      if (f.dropLease) f.db.advance(125000);
      await sendSunshineMessage(event.payload.conversation.id,
        'Open the [official manual](https://mrbrands.com/docs/ex100.pdf).', { brand: 'mr-brand' });
      if (f.exitAfterSend) throw new Error('Synthetic failure after sending');
    }
  `]
].map(([file, source]) => [new URL(file, import.meta.url).href, source]));
const hooks = registerHooks({ load(url, context, next) {
  return mocks.has(url) ? { format: 'module', shortCircuit: true, source: mocks.get(url) } : next(url, context);
} });
const { createSqlInbox, eventKey } = await import('../src/models/inbox/index.js');
const { processOneInboxJob } = await import('../src/services/messaging/worker/index.js');
test.after(() => { hooks.deregister(); delete globalThis.inboxDurabilityFixture; });

const appId = process.env.SUNSHINE_APP_ID;
function message(conversation, id, envelopeId = id) {
  return { id: envelopeId, type: 'conversation:message', payload: {
    conversation: { id: conversation },
    message: { id, content: { type: 'text', text: 'Synthetic customer question' }, author: { type: 'user' } }
  } };
}
function queues() {
  const db = sharedDatabase();
  const options = { pool: () => db, execute: db.execute };
  return { db, first: createSqlInbox(options), next: createSqlInbox(options) };
}

test('an acknowledged batch survives worker replacement, preserves order and deduplicates retries', async () => {
  const { db, first, next } = queues();
  const a = message('one', 'a');
  const b = message('one', 'b');
  const c = message('two', 'c');
  assert.deepEqual(await first.enqueueEvents([a, b, c, message('one', 'a', 'redelivery')], appId),
    { accepted: 3, duplicates: 1 });
  assert.deepEqual(await next.enqueueEvents([a, b], appId), { accepted: 0, duplicates: 2 });
  const jobA = await next.claimNext('worker-one');
  const jobC = await first.claimNext('worker-two');
  assert.equal(jobA.payload.payload.message.id, 'a');
  assert.equal(jobC.payload.payload.message.id, 'c');
  assert.equal(await next.claimNext('worker-three'), null);
  assert.equal(await next.finishJob(jobA, 'worker-one'), 'done');
  assert.equal(db.rows.get(jobA.event_id).payload_json, null);
  assert.equal((await first.claimNext('worker-two')).payload.payload.message.id, 'b');
  assert.notEqual(eventKey(a, appId), eventKey(a, 'another-app'));
  assert.notEqual(eventKey(a, appId), eventKey(message('two', 'a'), appId));
});

test('a crash before a send can be reclaimed, and an expired attempt cannot send or complete', async () => {
  const { db, first, next } = queues();
  await first.enqueueEvents([message('one', 'pre-fence'), message('one', 'next')], appId);
  const lost = await first.claimNext('worker-before-restart');
  db.advance(125_000);
  const resumed = await next.claimNext('worker-after-restart');
  assert.equal(lost.event_id, resumed.event_id);
  assert.equal(resumed.attempts, 2);
  await assert.rejects(first.markDeliveryStarted(lost, 'worker-before-restart'), { code: 'INBOX_LEASE_LOST' });
  await assert.rejects(first.finishJob(lost, 'worker-before-restart'), /lease was lost/);
  assert.equal(await next.renewLease(resumed, 'worker-after-restart'), true);
  assert.equal(await next.finishJob(resumed, 'worker-after-restart'), 'done');
  assert.equal((await next.claimNext('worker-after-restart')).payload.payload.message.id, 'next');
});

test('a crash after the delivery fence quarantines the turn and unblocks the conversation', async () => {
  const { db, first, next } = queues();
  const sent = message('one', 'fenced');
  await first.enqueueEvents([sent, message('one', 'later')], appId);
  const lost = await first.claimNext('old-worker');
  await first.markDeliveryStarted(lost, 'old-worker');
  db.advance(125_000);
  assert.equal((await next.claimNext('new-worker')).payload.payload.message.id, 'later');
  assert.equal(db.rows.get(lost.event_id).payload_json, null);
  assert.equal((await next.snapshot()).counts.delivery_uncertain, 1);
  assert.deepEqual(await next.enqueueEvents([sent], appId), { accepted: 0, duplicates: 1 });
});

test('definitive failures back off in conversation order, cap attempts and scrub failed payloads', async () => {
  const { db, first, next } = queues();
  await first.enqueueEvents([message('one', 'retry'), message('one', 'blocked')], appId);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const job = await first.claimNext('worker');
    assert.equal(job.attempts, attempt);
    assert.equal(job.payload.payload.message.id, 'retry');
    await first.markDeliveryStarted(job, 'worker');
    const outcome = await first.finishJob(job, 'worker', Object.assign(new Error('Known rejection'), { deliveryUncertain: false }));
    assert.equal(outcome, attempt < 5 ? 'pending' : 'failed');
    if (attempt < 5) {
      assert.equal(await next.claimNext('worker'), null);
      assert.equal(db.rows.get(job.event_id).delivery_started, false);
    } else {
      assert.equal(db.rows.get(job.event_id).payload_json, null);
    }
    db.advance(300_000);
  }
  assert.equal((await next.claimNext('worker')).payload.payload.message.id, 'blocked');
});

test('a lost acknowledgment of a committed SQL write deduplicates the provider replay', async () => {
  const { db, first, next } = queues();
  db.afterCommit = () => { throw new Error('Synthetic lost SQL acknowledgment'); };
  const event = message('one', 'written');
  await assert.rejects(first.enqueueEvents([event], appId), /lost SQL acknowledgment/);
  db.afterCommit = undefined;
  assert.deepEqual(await next.enqueueEvents([event], appId), { accepted: 0, duplicates: 1 });
  assert.equal((await next.snapshot()).active, 1);
  assert.equal((await next.claimNext('replacement')).payload.payload.message.id, 'written');
});

test('capacity rejection leaves the whole new batch uncommitted and permits known duplicates', async () => {
  const { db, first, next } = queues();
  for (let batch = 0; batch < 10; batch++) {
    const events = Array.from({ length: 100 }, (_, index) => message('one', `${batch}-${index}`));
    assert.equal((await first.enqueueEvents(events, appId)).accepted, 100);
  }
  assert.equal((await next.snapshot()).active, 1000);
  await assert.rejects(next.enqueueEvents([message('one', '0-0'), message('one', 'overflow')], appId), { code: 'INBOX_FULL' });
  assert.equal(db.rows.size, 1000);
  assert.deepEqual(await next.enqueueEvents([message('one', '0-0')], appId), { accepted: 0, duplicates: 1 });
});

test('the worker fences the actual serializer and records acknowledged buttons before finalizing', async () => {
  Object.assign(fixture, { db: sharedDatabase(), posts: [], exitAfterSend: true });
  const queue = createSqlInbox();
  await queue.enqueueEvents([message('one', 'post-then-fail')], appId);
  assert.equal(await processOneInboxJob('worker'), true);
  assert.deepEqual(fixture.db.calls, ['inbox_enqueue', 'inbox_claim', 'inbox_newer', 'inbox_fence', 'sunshine_post', 'link_delivery_save', 'inbox_finish']);
  const buttons = [{ type: 'link', text: 'official manual', uri: 'https://mrbrands.com/docs/ex100.pdf' }];
  assert.deepEqual(fixture.posts[0].payload.content.actions, buttons);
  assert.deepEqual(fixture.db.links.get('synthetic-reply-1'), buttons);
  assert.equal((await queue.snapshot()).counts.delivery_uncertain, 1);
  assert.equal(await processOneInboxJob('replacement'), false);
  assert.equal(fixture.posts.length, 1);
  fixture.exitAfterSend = false;
});

test('a quick text burst is answered once by the newest message; control replies are never folded', async () => {
  Object.assign(fixture, { db: sharedDatabase(), posts: [] });
  const queue = createSqlInbox();
  await queue.enqueueEvents([message('burst', 'first'), message('burst', 'second')], appId);
  assert.equal(await processOneInboxJob('worker'), true);
  assert.equal(fixture.posts.length, 0, 'The earlier message waits for the newer one');
  assert.equal((await queue.snapshot()).counts.done, 1);
  assert.equal(await processOneInboxJob('worker'), true);
  assert.equal(fixture.posts.length, 1);

  Object.assign(fixture, { db: sharedDatabase(), posts: [] });
  const accept = message('control', 'accept');
  accept.payload.message.content.text = 'yes please';
  await queue.enqueueEvents([accept, message('control', 'later')], appId);
  assert.equal(await processOneInboxJob('worker'), true);
  assert.equal(fixture.posts.length, 1, 'A handoff reply is processed on its own');
});

test('a stale worker cannot post, and a deterministic provider rejection remains retryable', async () => {
  Object.assign(fixture, { db: sharedDatabase(), posts: [], dropLease: true });
  const queue = createSqlInbox();
  await queue.enqueueEvents([message('one', 'stale-worker')], appId);
  await assert.rejects(processOneInboxJob('stale'), /lease was lost/);
  assert.equal(fixture.posts.length, 0);
  fixture.dropLease = false;
  fixture.rejectPost = true;
  assert.equal(await processOneInboxJob('new-worker'), true);
  assert.equal((await queue.snapshot()).counts.pending, 1);
  assert.equal(fixture.posts.length, 0);
  fixture.rejectPost = false;
  fixture.db.advance(300_000);
  assert.equal(await processOneInboxJob('new-worker'), true);
  assert.equal(fixture.posts.length, 1);
  assert.equal((await queue.snapshot()).counts.done, 1);
});

test('the authenticated webhook waits for shared SQL commit before returning HTTP 200', {
  skip: process.env.ZENDESK_TEST_LOCAL_HTTP !== '1'
}, async t => {
  const { createApp } = await import('../src/loaders/app/index.js');
  fixture.db = sharedDatabase();
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = (events, key = process.env.SUNSHINE_WEBHOOK_SECRET) => fetch(`${root}/sunshine/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
    body: JSON.stringify({ app: { id: appId }, events })
  });
  const event = message('one', 'ack');
  assert.equal((await post([event], 'incorrect-key')).status, 401);
  assert.equal((await post([])).status, 400);
  assert.equal((await post([{ ...event, payload: { ...event.payload, message: [] } }])).status, 400);
  assert.equal((await post([{ type: 'conversation:typing' }])).status, 200);
  assert.deepEqual(fixture.db.calls, []);

  let reachedCommit;
  let allowCommit;
  const entered = new Promise(resolve => { reachedCommit = resolve; });
  const held = new Promise(resolve => { allowCommit = resolve; });
  fixture.db.beforeCommit = async () => { reachedCommit(); await held; };
  let acknowledged = false;
  const pending = post([event]).then(response => { acknowledged = true; return response; });
  await entered;
  try {
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(acknowledged, false);
    assert.equal(fixture.db.rows.size, 0);
  } finally {
    allowCommit();
  }
  assert.equal((await pending).status, 200);
  assert.equal(fixture.db.rows.size, 1);
  fixture.db.beforeCommit = () => { throw new TypeError('Synthetic SQL driver failure'); };
  const unavailable = await post([message('one', 'new')]);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'Webhook could not be queued' });
  assert.equal(fixture.db.rows.size, 1);
  fixture.db.beforeCommit = undefined;
  assert.equal((await post([event])).status, 200);
  assert.equal(fixture.db.rows.size, 1);
  assert.equal((await fetch(`${root}/sunshine/inbox`)).status, 401);
  const diagnostics = await fetch(`${root}/sunshine/inbox`, { headers: { Authorization: `Bearer ${process.env.REPORT_API_KEY}` } });
  assert.equal(diagnostics.status, 200);
  const body = await diagnostics.json();
  assert.equal(body.counts.pending, 1);
  assert.ok(!JSON.stringify(body).includes('Synthetic customer question'));
});
