import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

process.env.ANTHROPIC_API_KEY = 'synthetic-monitoring-key';
process.env.MONITOR_SESSION_IDLE_HOURS = '2';
process.env.MONITOR_LOOKBACK_HOURS = '5';

// Run the actual report, session detector, evaluator, validation and SQL model.
// Only provider and database I/O are replaced; nothing leaves this process.
const fixture = {};
globalThis.monitoringEscalationFixture = fixture;
const sources = new Map([
  ['../src/api/zendesk/client/index.js', `export async function createZendeskClient() { return {}; }`],
  ['../src/api/zendesk/tickets/index.js', `
    export async function fetchIncrementalTicketsPage(client, params) {
      const f = globalThis.monitoringEscalationFixture;
      f.calls.exports.push(params);
      const page = f.pages[f.calls.exports.length - 1];
      return { data: page || { tickets: f.tickets, end_of_stream: true } };
    }
  `],
  ['../src/api/zendesk/conversations/index.js', `
    export async function fetchConversationEvents(client, id) {
      const f = globalThis.monitoringEscalationFixture;
      f.calls.conversations.push(String(id));
      return structuredClone(f.events.get(String(id)) || []);
    }
  `],
  ['../src/loaders/database/sql/index.js', `
    export function getPool() {
      return { request() {
        const params = {};
        return {
          input(name, type, value) { params[name] = value; return this; },
          async query() {
            const f = globalThis.monitoringEscalationFixture;
            return { recordset: [...f.records.values()].filter(row => row.ticket_id === params.ticketId) };
          }
        };
      } };
    }
  `],
  ['../src/common/utils/boundedSql/index.js', `
    export async function executeBoundedSql(db, query, params) {
      const f = globalThis.monitoringEscalationFixture;
      if (query.includes('SELECT DISTINCT s.ticket_id')) {
        f.calls.exclusionReads++;
        if (f.failExclusions) throw new Error('Synthetic exclusion read failure');
        const candidates = new Set(JSON.parse(params.ticketIds));
        return { recordset: [...f.records.values()].filter(row => candidates.has(row.ticket_id) &&
          (row.csat_score === 'escalated' || row.monitoring_status === 'escalated')) };
      }
      if (query.includes('bot_message_link_deliveries')) {
        if (f.failLinkRead) throw new Error('Synthetic link evidence read failure');
        return { recordset: JSON.parse(params.messageIds).filter(id => f.deliveredButtons.has(id))
          .map(id => ({ message_id: id, links_json: JSON.stringify(f.deliveredButtons.get(id)) })) };
      }
      if (f.failSave) throw new Error('Synthetic final save failure');
      if (query.includes('BEGIN TRANSACTION')) {
        if (f.records.has(params.session_id)) return { recordset: [{ written: 0 }] };
        f.records.set(params.session_id, structuredClone(params));
        f.calls.saved++;
        return { recordset: [{ written: 1 }] };
      }
      const existing = f.records.get(params.session_id);
      if (!existing || existing.csat_score === 'escalated') return { recordset: [{ written: 0 }] };
      f.records.set(params.session_id, { ...existing, csat_score: 'escalated', monitoring_status: 'escalated',
        human_required: true, follow_up_required: true, confidence: params.confidence,
        reason: params.reason, updated_at: params.updated_at });
      f.calls.corrected++;
      return { recordset: [{ written: 1 }] };
    }
  `],
  ['../src/models/handoff/index.js', `
    export async function listConfirmedHandoffTransfers(db, messageIds) {
      const f = globalThis.monitoringEscalationFixture;
      f.calls.transferReads++;
      return f.transfers.filter(row => messageIds.includes(row.source_message_id) || messageIds.includes(row.form_message_id));
    }
  `],
  ['../src/api/anthropic/messages/index.js', `
    export async function requestMonitoringEvaluation(request) {
      const f = globalThis.monitoringEscalationFixture;
      f.calls.evaluations++;
      f.evaluationInput = JSON.parse(request.messages[0].content);
      return { data: { content: [{ type: 'text', text: JSON.stringify({
        customer_satisfaction: 'satisfied', human_required: false, follow_up_required: false,
        confidence: 'high', reason: 'The requested instructions were supplied.', customer_intent: null
      }) }] } };
    }
  `],
  ['../src/services/monitoring/intents/index.js', `
    export async function resolveMonitoringIntent() {
      globalThis.monitoringEscalationFixture.calls.intents++;
      return null;
    }
  `]
].map(([relative, source]) => [new URL(relative, import.meta.url).href, source]));
const hooks = registerHooks({ load(url, context, nextLoad) {
  return sources.has(url) ? { format: 'module', shortCircuit: true, source: sources.get(url) } : nextLoad(url, context);
} });
const { runReport } = await import('../src/services/monitoring/report/index.js');
const { sessionEvaluationRecord } = await import('../src/services/monitoring/evaluation/index.js');
const { normalizeConversationEvents, detectMonitoringSessions } = await import('../src/services/monitoring/sessions/index.js');
const { monitoringRecord } = await import('../src/common/monitoring/validation/index.js');
test.after(() => { hooks.deregister(); delete globalThis.monitoringEscalationFixture; });

const hour = 3_600_000;
function resetCalls() {
  fixture.calls = { exports: [], conversations: [], exclusionReads: 0, transferReads: 0, saved: 0, corrected: 0, evaluations: 0, intents: 0 };
}
test.beforeEach(() => {
  Object.assign(fixture, { now: Date.now() - 1000, tickets: [], pages: [], events: new Map(), records: new Map(),
    transfers: [], failExclusions: false, failSave: false, failLinkRead: false, evaluationInput: null, deliveredButtons: new Map() });
  resetCalls();
});
function event(id, speaker, at, text = `${speaker} message`) {
  return { id, reference: `zen:sunco:conversation_message:${id}`, type: 'Messaging::ConversationMessage',
    created_at: new Date(at).toISOString(), author: { type: { Customer: 'user', Bot: 'business', Agent: 'agent' }[speaker] }, content: { text } };
}
function addTicket(id, events, tags = []) {
  const ticket = { id, requester_id: 7, subject: 'Synthetic support conversation', support_type: 'ai_agent', tags,
    created_at: new Date(fixture.now - 7 * 24 * hour).toISOString(), updated_at: new Date(fixture.now - 1000).toISOString() };
  fixture.tickets.push(ticket);
  fixture.events.set(String(id), events);
  return ticket;
}
function seed(ticket, events, score) {
  const [session] = detectMonitoringSessions(normalizeConversationEvents(events, ticket.requester_id), 2 * hour);
  const record = sessionEvaluationRecord(ticket, session, { customer_satisfaction: score, confidence: 'high',
    human_required: score === 'escalated', follow_up_required: false, reason: 'Original saved outcome.' }, fixture.now);
  fixture.records.set(record.session_id, record);
  return record;
}

test('an active escalated ticket closes immediately and remains excluded after a restart and tag removal', async () => {
  const ticket = addTicket(101, [event('question', 'Customer', fixture.now - 60_000),
    event('answer', 'Bot', fixture.now - 50_000), event('agent', 'Agent', fixture.now - 40_000)], ['escalated_to_agent']);
  const first = await runReport();
  assert.equal(first.success, true);
  assert.equal(first.summary.evaluated_sessions, 1);
  assert.equal(first.results[0].customer_satisfaction, 'escalated');
  assert.equal(fixture.records.size, 1);
  const [record] = fixture.records.values();
  assert.ok(new Date(record.evaluated_at) < new Date(record.evaluation_due_at));
  assert.equal(new Date(record.evaluation_due_at) - new Date(record.last_customer_at), 2 * hour);
  assert.equal(fixture.calls.evaluations, 0);
  assert.equal(fixture.calls.intents, 0);

  // Only persisted SQL rows survive this simulated process restart.
  fixture.records = new Map(structuredClone([...fixture.records]));
  ticket.tags = [];
  ticket.support_type = 'agent';
  resetCalls();
  const next = await runReport();
  assert.equal(next.success, true);
  assert.equal(next.summary.excluded_tickets, 1);
  assert.deepEqual(fixture.calls.conversations, []);
  assert.equal(fixture.calls.transferReads, 0);
  assert.equal(fixture.calls.evaluations, 0);
  assert.equal(fixture.records.size, 1);
});

test('five days of continuous human conversation produce only one final escalation entry', async () => {
  const start = fixture.now - 5 * 24 * hour;
  const events = [event('first', 'Customer', start), event('bot', 'Bot', start + 1000), event('human', 'Agent', start + 2000)];
  for (let h = 1; h <= 5 * 24; h++) events.push(event(`return-${h}`, 'Customer', start + h * hour));
  addTicket(102, events);
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.summary.evaluated_sessions, 1);
  assert.equal(fixture.records.size, 1);
  assert.equal(result.results[0].customer_satisfaction, 'escalated');
  assert.equal(fixture.calls.evaluations, 0);
  resetCalls();
  await runReport();
  assert.deepEqual(fixture.calls.conversations, []);
  assert.equal(fixture.records.size, 1);
});

test('verified transfer history stops monitoring before an agent reply or two-hour gap', async () => {
  addTicket(103, [event('request', 'Customer', fixture.now - 60_000), event('reply', 'Bot', fixture.now - 50_000)]);
  fixture.transfers = [{ source_message_id: 'request', transfer_started_at: new Date(fixture.now - 40_000),
    confirmed_at: new Date(fixture.now - 30_000) }];
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.results[0].customer_satisfaction, 'escalated');
  assert.equal(fixture.calls.evaluations, 0);
  assert.equal(fixture.calls.intents, 0);
});

test('historical escalations are excluded before conversation retrieval while another AI ticket is evaluated', async () => {
  const oldEvents = [event('old-question', 'Customer', fixture.now - 4 * hour), event('old-human', 'Agent', fixture.now - 4 * hour + 1000)];
  seed(addTicket(104, oldEvents), oldEvents, 'escalated');
  addTicket(105, [event('ai-question', 'Customer', fixture.now - 3 * hour), event('ai-answer', 'Bot', fixture.now - 3 * hour + 1000)]);
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.summary.excluded_tickets, 1);
  assert.deepEqual(fixture.calls.conversations, ['105']);
  assert.equal(result.results[0].customer_satisfaction, 'satisfied');
  assert.equal(fixture.calls.evaluations, 1);
});

test('a later human session preserves an earlier saved AI outcome and stops all subsequent sessions', async () => {
  const earlier = [event('early-question', 'Customer', fixture.now - 6 * hour), event('early-answer', 'Bot', fixture.now - 6 * hour + 1000)];
  const ticket = addTicket(106, [...earlier, event('new-question', 'Customer', fixture.now - 60_000), event('new-agent', 'Agent', fixture.now - 50_000)]);
  const original = seed(ticket, earlier, 'satisfied');
  const before = structuredClone(original);
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(fixture.records.size, 2);
  assert.deepEqual(fixture.records.get(original.session_id), before);
  assert.equal(result.results[0].session_number, 2);
  assert.equal(fixture.calls.evaluations, 0);
  resetCalls();
  await runReport();
  assert.deepEqual(fixture.calls.conversations, []);
});

test('a completed session with newly discovered escalation becomes the single final record', async () => {
  const events = [event('saved-question', 'Customer', fixture.now - 3 * hour), event('saved-answer', 'Bot', fixture.now - 3 * hour + 1000)];
  const ticket = addTicket(107, [...events, event('lagged-human', 'Agent', fixture.now - 3 * hour + 2000)]);
  const original = seed(ticket, events, 'satisfied');
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(fixture.calls.corrected, 1);
  assert.equal(fixture.records.size, 1);
  const final = fixture.records.get(original.session_id);
  assert.equal(final.csat_score, 'escalated');
  assert.equal(final.report_date, original.report_date);
  assert.equal(final.evaluated_at, original.evaluated_at);
  assert.equal(fixture.calls.evaluations, 0);
});

test('a late agent-only reply preserves the prior score and leaves one terminal record', async () => {
  const early = fixture.now - 4 * hour;
  const handoffAt = fixture.now - hour;
  const previous = [event('closed-question', 'Customer', early), event('closed-answer', 'Bot', early + 1000)];
  const ticket = addTicket(115, [...previous, event('late-agent', 'Agent', handoffAt),
    event('later-customer', 'Customer', handoffAt + 1000), event('later-agent', 'Agent', handoffAt + 2000)]);
  const original = seed(ticket, previous, 'satisfied');
  const first = await runReport();
  assert.equal(first.success, true);
  assert.deepEqual(first.results.map(row => row.customer_satisfaction), ['escalated']);
  assert.deepEqual(fixture.records.get(original.session_id), original);
  const terminal = [...fixture.records.values()].find(record => record.csat_score === 'escalated');
  assert.equal(terminal.session_number, 2);
  assert.match(terminal.first_message_id, /^handoff:[a-f0-9]{64}$/);
  assert.equal(+new Date(terminal.session_started_at), handoffAt);
  assert.equal(+new Date(terminal.last_customer_at), early);
  assert.equal(terminal.message_count, 1);
  assert.equal(fixture.calls.corrected, 0);
  assert.equal(fixture.calls.evaluations, 0);
  resetCalls();
  assert.equal((await runReport()).summary.excluded_tickets, 1);
  assert.deepEqual(fixture.calls.conversations, []);
  assert.equal(fixture.records.size, 2);
});

test('a transfer confirmed after the idle gap creates a separate terminal entry', async () => {
  const early = fixture.now - 4 * hour;
  const previous = [event('transfer-request', 'Customer', early), event('early-help', 'Bot', early + 1000)];
  const ticket = addTicket(116, previous);
  const original = seed(ticket, previous, 'satisfied');
  fixture.transfers = [{ source_message_id: 'transfer-request', transfer_started_at: new Date(early + 2000),
    confirmed_at: new Date(fixture.now - hour) }];
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.results[0].customer_satisfaction, 'escalated');
  assert.deepEqual(fixture.records.get(original.session_id), original);
  const terminal = [...fixture.records.values()].find(record => record.csat_score === 'escalated');
  assert.equal(terminal.message_count, 0);
  assert.equal(+new Date(terminal.session_started_at), fixture.now - hour);
  assert.equal(fixture.calls.evaluations, 0);
});

test('labels alone cannot satisfy a document request, while an acknowledged button can', async () => {
  const start = fixture.now - 3 * hour;
  const claim = 'Please send me the EX100 instruction manual.';
  const answer = 'Here is the EX100 instruction manual.';
  const events = [event('manual-request', 'Customer', start, claim), event('manual-answer', 'Bot', start + 2000, answer)];
  addTicket(117, events);
  const button = { type: 'link', text: 'EX100 manual', uri: 'https://mrbrands.com/files/ex100-manual.pdf' };
  const missingLink = await runReport();
  // 'neutral' was folded into 'satisfied' (80d3f87); the unverified link still requires follow-up.
  assert.equal(missingLink.results[0].customer_satisfaction, 'satisfied');
  assert.match(missingLink.results[0].reason, /could not be verified/);
  assert.equal(missingLink.results[0].follow_up_required, true);
  assert.equal(fixture.evaluationInput.target_session.messages[1].link_buttons, undefined);

  fixture.tickets = [];
  const comment = { id: 'mirrored-comment', type: 'Comment', author: { type: 'business' },
    created_at: new Date(start + 1000).toISOString(), content: { text: answer } };
  addTicket(118, [events[0], comment, events[1]]);
  fixture.deliveredButtons.set('manual-answer', [button]);
  const confirmedLink = await runReport();
  assert.equal(confirmedLink.results[0].customer_satisfaction, 'satisfied');
  assert.equal(fixture.evaluationInput.target_session.messages.length, 2);
  assert.deepEqual(fixture.evaluationInput.target_session.messages[1].link_buttons, [button]);
});

test('document evidence read failures retry rather than storing an inaccurate outcome', async () => {
  const at = fixture.now - 3 * hour;
  const attachment = event('sent-pdf', 'Bot', at + 1000, '');
  attachment.content = { type: 'file', media_url: 'https://media.smooch.io/private/synthetic.pdf', file_name: 'EX100 manual.pdf' };
  addTicket(119, [event('want-pdf', 'Customer', at, 'Please share the EX100 manual.'), attachment]);
  fixture.failLinkRead = true;
  assert.equal((await runReport()).success, false);
  assert.equal(fixture.records.size, 0);
  fixture.failLinkRead = false;
  assert.equal((await runReport()).results[0].customer_satisfaction, 'satisfied');
  assert.deepEqual(fixture.evaluationInput.target_session.messages[1].file_attachments,
    [{ name: 'EX100 manual.pdf', media_type: '' }]);
  assert.ok(!JSON.stringify(fixture.evaluationInput).includes('smooch.io'));
});

test('a tag, bot handoff wording, private note or unconfirmed transfer does not permanently exclude a ticket', async () => {
  const note = event('private-note', 'Agent', fixture.now - 2 * hour);
  note.metadata = { public: false };
  addTicket(108, [event('offer-question', 'Customer', fixture.now - 3 * hour),
    event('offer-answer', 'Bot', fixture.now - 3 * hour + 1000, 'I am connecting you to a human agent.'), note],
    ['escalated_to_agent']);
  fixture.transfers = [{ source_message_id: 'offer-question', transfer_started_at: new Date(fixture.now - 2 * hour), confirmed_at: null }];
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.results[0].customer_satisfaction, 'satisfied');
  resetCalls();
  const next = await runReport();
  assert.equal(next.summary.excluded_tickets, 0);
  assert.deepEqual(fixture.calls.conversations, ['108']);
  assert.equal(fixture.calls.evaluations, 0, 'A completed AI session is still not rescored');
});

test('future transfer evidence cannot exclude or escalate the present AI session', async () => {
  addTicket(109, [event('present-question', 'Customer', fixture.now - 3 * hour), event('present-answer', 'Bot', fixture.now - 3 * hour + 1000),
    event('future-human', 'Agent', fixture.now + hour)]);
  fixture.transfers = [{ source_message_id: 'present-question', transfer_started_at: new Date(fixture.now + hour), confirmed_at: new Date(fixture.now + hour + 1000) }];
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.results[0].customer_satisfaction, 'satisfied');
});

test('an exclusion read failure prevents conversation fetches and scoring', async () => {
  addTicket(110, [event('unread', 'Customer', fixture.now - 3 * hour)]);
  fixture.failExclusions = true;
  const result = await runReport();
  assert.equal(result.success, false);
  assert.deepEqual(fixture.calls.conversations, []);
  assert.equal(fixture.calls.evaluations, 0);
});

test('a failed final save is retried and only a successful durable save stops future monitoring', async () => {
  addTicket(111, [event('retry-question', 'Customer', fixture.now - 60_000),
    event('retry-agent', 'Agent', fixture.now - 50_000)], ['escalated_to_agent']);
  fixture.failSave = true;
  assert.equal((await runReport()).success, false);
  assert.equal(fixture.records.size, 0);
  fixture.failSave = false;
  resetCalls();
  assert.equal((await runReport()).success, true);
  assert.equal(fixture.records.size, 1);
  resetCalls();
  assert.equal((await runReport()).summary.excluded_tickets, 1);
  assert.deepEqual(fixture.calls.conversations, []);
});

test('exclusion covers every export page', async () => {
  const events = [event('page-question', 'Customer', fixture.now - 3 * hour)];
  const one = addTicket(112, events);
  const two = addTicket(113, events);
  seed(one, events, 'escalated');
  seed(two, events, 'escalated');
  fixture.pages = [{ tickets: [one], end_of_stream: false, after_cursor: 'second-page' }, { tickets: [two], end_of_stream: true }];
  const result = await runReport();
  assert.equal(result.success, true);
  assert.equal(result.summary.excluded_tickets, 2);
  assert.equal(fixture.calls.exports.length, 2);
  assert.equal(fixture.calls.exports[1].cursor, 'second-page');
  assert.deepEqual(fixture.calls.conversations, []);
});

test('only an escalated result may be persisted before the customer inactivity deadline', () => {
  const events = [event('early-close', 'Customer', fixture.now - 60_000)];
  const ticket = addTicket(114, events);
  const record = seed(ticket, events, 'escalated');
  assert.doesNotThrow(() => monitoringRecord(record));
  assert.throws(() => monitoringRecord({ ...record, csat_score: 'satisfied', monitoring_status: 'evaluated' }), /Invalid monitoring session timeline/);
});
