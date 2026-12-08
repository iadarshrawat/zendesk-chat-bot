import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { sessionFromRow, summarizeMonitoringCounts, rankIssueCounts } from '../src/common/monitoring/reportData/index.js';
import { reportFilters } from '../src/middlewares/validation/monitoring/index.js';
import { MONITORING_SCORES } from '../src/common/monitoring/validation/index.js';
import {
  fetchMonitoringIssues,
  fetchMonitoringPage,
  fetchMonitoringSummary,
  monitoringApiErrorMessage
} from '../navbar/assets/js/monitoringApi.js';
import { fetchExportSessions } from '../navbar/assets/js/excelExport.js';
import { formatTimestamp, setDisplayTimeZone } from '../navbar/assets/js/formatters.js';
import { MONITORING_API } from '../navbar/assets/js/monitoringConfig.js';

// The navbar app and the backend ship separately; this keeps their report contract in step.
const INTENT = 'a'.repeat(64);
const row = (n, score, extra = {}) => ({
  session_id: `ai-monitor:v2:${1000 + n}:msg-${n}`, ticket_id: String(1000 + n), session_number: 1,
  session_started_at: new Date('2026-12-01T10:00:00Z'), session_last_customer_at: new Date('2026-12-01T10:05:00Z'),
  evaluated_at: new Date('2026-12-01T12:00:00Z'), ticket_subject: `Subject ${n}`, ticket_created_at: new Date('2026-12-01T09:59:00Z'),
  ticket_requester_id: '555', session_first_message_id: `msg-${n}`, session_last_message_at: new Date('2026-12-01T10:06:00Z'),
  session_message_count: 6, evaluation_due_at: new Date('2026-12-01T12:06:00Z'), report_date: new Date('2026-12-01T00:00:00Z'),
  score, reason: 'Answered', monitoring_status: score === 'escalated' ? 'escalated' : 'evaluated', confidence: 'high',
  human_required: score === 'escalated', follow_up_required: false, key_issue: 'Tracking', issue_type: 'order_status',
  updated_at: new Date(Date.UTC(2026, 11, 1, 12, n)), intent_id: n % 2 ? INTENT : null, intent_classified_at: null,
  intent_name: n % 2 ? 'Order status' : null, intent_product: null, ...extra
});

/** A stand-in for the Zendesk proxy that answers with the backend's own validation and report shapes. */
function backendClient(rows, requests = []) {
  return {
    async request({ url }) {
      const parsed = new URL(url);
      const query = Object.fromEntries(parsed.searchParams);
      const route = parsed.pathname.split('/').pop();
      requests.push({ route, query });
      let filters;
      try {
        filters = reportFilters(route === 'sessions' ? query : { from: query.from, to: query.to, search: query.search, score: query.score });
      } catch (error) {
        throw { status: 400, responseJSON: { success: false, error: error.message } };
      }
      const matching = rows.filter(r => (!filters.score || r.score === filters.score) &&
        (!filters.intent || r.intent_id === filters.intent || (filters.intent === 'unidentified' && r.intent_id === null)));
      if (route === 'sessions') {
        const start = filters.after ? matching.findIndex(r => r.session_id === filters.after.session_id) + 1 : 0;
        const page = matching.slice(start, start + filters.limit);
        const hasMore = start + filters.limit < matching.length;
        const sessions = page.map(sessionFromRow);
        const last = sessions.at(-1);
        const cursor = hasMore ? Buffer.from(JSON.stringify({ version: 1, filters: filters.fingerprint,
          report_date: last.report_date, updated_at: last.updated_at, session_id: last.session_id })).toString('base64url') : null;
        return { success: true, applied_filters: { intent: filters.intent || null }, sessions,
          pagination: { limit: filters.limit, has_more: hasMore, next_cursor: cursor } };
      }
      const byKey = (key) => {
        const counts = new Map();
        for (const r of matching) counts.set(r[key], (counts.get(r[key]) || 0) + 1);
        return [...counts];
      };
      if (route === 'summary') {
        return { success: true, summary: summarizeMonitoringCounts(byKey('score').map(([score, count]) =>
          ({ score, session_count: String(count), ticket_count: String(count) }))) };
      }
      const { issues, totalSessions } = rankIssueCounts(byKey('intent_id').map(([intent_id, count]) =>
        ({ intent_id, intent_name: intent_id ? 'Order status' : null, product: null, description: null, session_count: String(count) })));
      return { success: true, scope: 'search', total_sessions: totalSessions, issues };
    }
  };
}

const RANGE = { from: '2026-11-08', to: '2026-12-07', search: '', score: '' };
const ROWS = [row(1, 'satisfied'), row(2, 'unsatisfied'), row(3, 'escalated'), row(4, 'insufficient_data')];

test('the navbar accepts every current backend report response', async () => {
  const client = backendClient(ROWS);
  const page = await fetchMonitoringPage(client, RANGE);
  assert.equal(page.sessions.length, 4);
  const summary = await fetchMonitoringSummary(client, RANGE);
  assert.equal(summary.sessions, 4);
  assert.equal(summary.estimatedSatisfactionPercent, 50);
  const issues = await fetchMonitoringIssues(client, RANGE);
  assert.equal(issues.totalSessions, 4);
  assert.equal((await fetchMonitoringPage(client, { ...RANGE, intent: INTENT })).sessions.length, 2);
  assert.equal((await fetchMonitoringPage(client, { ...RANGE, intent: 'unidentified' })).sessions.length, 2);
});

test('every satisfaction option in the navbar is a score the backend accepts', async () => {
  const html = readFileSync(new URL('../navbar/assets/index.html', import.meta.url), 'utf8');
  const select = html.slice(html.indexOf('id="score-filter"'), html.indexOf('</select>', html.indexOf('id="score-filter"')));
  const options = [...select.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]).filter(Boolean);
  assert.deepEqual([...options].sort(), [...MONITORING_SCORES].sort());
  for (const score of options) await fetchMonitoringPage(backendClient(ROWS), { ...RANGE, score });
});

test('session details carry the issue type, confidence and review flags', async () => {
  const [session] = (await fetchMonitoringPage(backendClient([row(3, 'escalated')]), RANGE)).sessions;
  assert.equal(session.issueType, 'order_status');
  assert.equal(session.confidence, 'high');
  assert.equal(session.humanRequired, true);
  assert.equal(session.followUpRequired, false);
});

test('Excel export pages at the backend maximum and follows the cursor to the end', async () => {
  const many = Array.from({ length: 230 }, (_, n) => row(n + 1, 'satisfied'));
  const requests = [];
  const sessions = await fetchExportSessions(backendClient(many, requests), RANGE);
  assert.equal(sessions.length, 230);
  assert.equal(MONITORING_API.exportPageSize, 100);
  assert.deepEqual(requests.map(request => request.query.limit), ['100', '100', '100']);
});

test("the backend's own error reasons reach the agent", () => {
  assert.match(monitoringApiErrorMessage({ status: 400, responseJSON: { error: 'Page cursor is invalid or belongs to a different search.' } }),
    /cursor is invalid/);
  assert.match(monitoringApiErrorMessage({ status: 503, responseText: JSON.stringify({ error: 'Report access is not configured' }) }),
    /REPORT_API_KEY/);
  assert.match(monitoringApiErrorMessage({ status: 503, responseJSON: { error: 'Monitoring data is temporarily unavailable.' } }),
    /temporarily unavailable\. Please try again shortly/);
  assert.match(monitoringApiErrorMessage({ status: 401 }), /REPORT_API_KEY/);
});

test("timestamps follow the agent's time zone and fall back to UTC", () => {
  assert.equal(setDisplayTimeZone('America/New_York'), true);
  assert.match(formatTimestamp('2026-12-07T18:45:00Z'), /13:45 EST/);
  assert.equal(setDisplayTimeZone('Not/AZone'), false);
  assert.match(formatTimestamp('2026-12-07T18:45:00Z'), /18:45 UTC/);
});

test('the app manifest keeps the secure key and a hostname-only backend setting', () => {
  const manifest = JSON.parse(readFileSync(new URL('../navbar/manifest.json', import.meta.url), 'utf8'));
  const key = manifest.parameters.find(parameter => parameter.name === 'monitoring_api_key');
  assert.equal(key.secure, true);
  assert.deepEqual(manifest.domainWhitelist, ['{{setting.monitoring_api_hostname}}']);
  assert.doesNotMatch(JSON.stringify(manifest.author), /example\.com/);
});
