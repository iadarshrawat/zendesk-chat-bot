import { MONITORING_SCORES, SATISFACTION_SCORES, monitoringIssueType, normalizeMonitoringScore } from '../validation/index.js';
import { customerIntentId } from '../intent/index.js';

function iso(value) {
  return value instanceof Date ? value.toISOString() : value || null;
}

/**
 * Serialize SQL timestamps and preserve the existing session identities and report aliases.
 * @param {Object} row - SQL monitoring session row.
 * @returns {Object} The session object returned by the monitoring API.
 */
export function sessionFromRow(row) {
  const result = {
    ...row,
    score: normalizeMonitoringScore(row.score),
    record_id: row.session_id,
    external_id: row.session_id
  };
  result.record_name = `Ticket #${row.ticket_id} | session ${row.session_number}`;
  for (const field of [
    'ticket_created_at',
    'session_started_at',
    'session_last_customer_at',
    'session_last_message_at',
    'evaluation_due_at',
    'evaluated_at',
    'updated_at',
    'intent_classified_at'
  ]) {
    result[field] = iso(row[field]);
  }
  result.created_at = result.ticket_created_at;
  result.report_date = iso(row.report_date)?.slice(0, 10) || null;
  result.issue_type = monitoringIssueType(row.issue_type);
  result.intent_id = customerIntentId(row.intent_id);
  result.intent_name = row.intent_name || null;
  result.intent_product = row.intent_product || null;

  return result;
}

/**
 * Calculate the existing page-scoped ticket, session, and satisfaction counts.
 * @param {Array<Object>} sessions - Detected or reported customer sessions.
 * @returns {Object} The monitoring summary for the supplied page only.
 */
export function summarizeSessions(sessions) {
  const breakdown = Object.fromEntries(MONITORING_SCORES.map(score => [score, 0]));
  const scoredTickets = new Set();
  for (const session of sessions) {
    const score = normalizeMonitoringScore(session.score);
    if (Object.hasOwn(breakdown, score)) {
      breakdown[score] += 1;
    }
    if (SATISFACTION_SCORES.includes(score)) scoredTickets.add(session.ticket_id);
  }
  const scored = breakdown.satisfied + breakdown.unsatisfied;
  const tickets = new Set(sessions.map(session => session.ticket_id)).size;

  return {
    total_tickets: tickets,
    distinct_tickets: tickets,
    total_sessions: sessions.length,
    scored_tickets: scoredTickets.size,
    scored_sessions: scored,
    skipped_insufficient: breakdown.insufficient_data,
    csat_percent: scored ? Math.round((breakdown.satisfied / scored) * 100) : null,
    score_breakdown: breakdown,
    scope: 'page'
  };
}

/**
 * Convert SQL aggregate counts into overview totals for the complete filtered search.
 * @param {Array<Object>} rows - Session and latest-ticket counts grouped by score.
 * @returns {Object} Full-search totals, both breakdowns, and the scored-session satisfaction percentage.
 */
export function summarizeMonitoringCounts(rows) {
  const sessionScores = Object.fromEntries(MONITORING_SCORES.map(score => [score, 0]));
  const ticketScores = { ...sessionScores };
  for (const row of rows) {
    const score = normalizeMonitoringScore(row.score);
    const sessions = Number(row.session_count);
    const tickets = Number(row.ticket_count);
    if (
      !MONITORING_SCORES.includes(score) ||
      !Number.isSafeInteger(sessions) ||
      sessions < 0 ||
      !Number.isSafeInteger(tickets) ||
      tickets < 0 ||
      tickets > sessions
    ) {
      throw new Error('Invalid monitoring summary counts');
    }
    sessionScores[score] += sessions;
    ticketScores[score] += tickets;
  }
  const scored = sessionScores.satisfied + sessionScores.unsatisfied;

  return {
    scope: 'search',
    total_tickets: Object.values(ticketScores).reduce((total, count) => total + count, 0),
    total_sessions: Object.values(sessionScores).reduce((total, count) => total + count, 0),
    ticket_score_breakdown: ticketScores,
    score_breakdown: sessionScores,
    csat_percent: scored ? Math.round((sessionScores.satisfied / scored) * 100) : null
  };
}

/**
 * Rank canonical customer intents and calculate their share of matched sessions.
 * @param {Array<Object>} rows - SQL intent metadata and counts, including unclassified sessions.
 * @returns {Object} issues in descending frequency and totalSessions.
 */
export function rankIssueCounts(rows) {
  const issues = rows.map(row => ({
    intent_id: customerIntentId(row.intent_id),
    intent_name: row.intent_name || 'Intent not detected',
    product: row.product || null,
    description: row.description || null,
    session_count: Number(row.session_count)
  }));
  const totalSessions = issues.reduce((total, issue) => total + issue.session_count, 0);
  for (const issue of issues) {
    issue.percentage = totalSessions ? Math.round((issue.session_count / totalSessions) * 1000) / 10 : 0;
  }
  issues.sort((first, second) => second.session_count - first.session_count || first.intent_name.localeCompare(second.intent_name));

  return { issues, totalSessions };
}
