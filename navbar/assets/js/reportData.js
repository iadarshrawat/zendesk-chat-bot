// js/: session data. This file converts SQL rows and calculates the displayed page totals.
import { MONITORING_API } from "./monitoringConfig.js";
const COMPLETED_STATUSES = new Set(["evaluated", "escalated"]);
export const SATISFACTION_SCORES = [
  "satisfied",
  "unsatisfied",
  "escalated",
  "insufficient_data",
];

/**
 * Choose the saved directory page or the selected intent's independent session page.
 * @param {Object} state - Dashboard state, including the active tab and optional intentView.
 * @returns {Object} The session page used by the shared table and navigation controls.
 */
export function displayedSessionPage(state) {
  return state.activeTab === "issues" && state.intentView
    ? state.intentView
    : state;
}

/**
 * Select one page of the cached intent ranking without changing full-search counts.
 * @param {Object} state - Dashboard state with issues and its saved issuesPage.
 * @returns {Object} Visible rows, page number, and total pages.
 */
export function issuePage(state) {
  const size = MONITORING_API.pageSize;
  const pages = Math.max(1, Math.ceil(state.issues.length / size));
  const page = Math.min(Math.max(1, state.issuesPage || 1), pages);
  const start = (page - 1) * size;
  return { page, pages, rows: state.issues.slice(start, start + size) };
}

/**
 * Provide one pagination state for the directory, common issues, and an intent's sessions.
 * @param {Object} state - Dashboard state and the active view.
 * @returns {Object} Page label, visible row count, readiness, and navigation availability.
 */
export function displayedPagination(state) {
  const isIssues = state.activeTab === "issues" && !state.intentView;
  const view = isIssues ? issuePage(state) : displayedSessionPage(state);
  return {
    isIssues,
    page: view.page,
    pages: isIssues ? view.pages : null,
    count: isIssues ? view.rows.length : view.sessions.length,
    loaded: isIssues ? state.issuesLoaded : view.loaded,
    hasPrevious: view.page > 1,
    hasNext: isIssues ? view.page < view.pages : Boolean(view.nextPagePosition),
  };
}

/**
 * Convert a SQL field to trimmed text while preserving exact identifier digits.
 * @returns {string} Trimmed text, or an empty string for a missing value.
 */
function text(value) {
  return value == null ? "" : String(value).trim();
}

/**
 * Keep SQL bit columns as true/false, and anything else as unknown.
 * @returns {boolean|null} The flag, or null when the backend did not record it.
 */
function flag(value) {
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  return null;
}

/**
 * Count sessions for each supported satisfaction score.
 * @returns {Object} Counts keyed by the current satisfaction scores.
 */
function scoreCounts(sessions) {
  const counts = {};
  for (const score of SATISFACTION_SCORES) counts[score] = 0;
  for (const session of sessions) {
    if (Object.hasOwn(counts, session.score)) counts[session.score] += 1;
  }
  return counts;
}

/**
 * Compare two sessions for sorting by newest evaluation and then session number.
 * @returns {number} A negative value puts the first session before the second; zero keeps equal order.
 */
export function compareSessionsNewestFirst(first, second) {
  const firstDate = first.evaluatedAt || first.reportDate;
  const secondDate = second.evaluatedAt || second.reportDate;
  const dateOrder = secondDate.localeCompare(firstDate);
  if (dateOrder !== 0) return dateOrder;
  return second.sessionNumber - first.sessionNumber;
}

/**
 * Convert one completed SQL monitoring session to the fields used by this app.
 * @returns {Object|null} A normalized session, or null for an invalid or incomplete row.
 */
export function sessionFromRecord(record) {
  if (!text(record?.session_id).startsWith("ai-monitor:v2:")) return null;

  const ticketId = text(record.ticket_id);
  const sessionNumber = Number(record.session_number);
  if (
    !/^\d+$/.test(ticketId) ||
    !Number.isSafeInteger(sessionNumber) ||
    sessionNumber < 1 ||
    !COMPLETED_STATUSES.has(record.monitoring_status)
  ) {
    return null;
  }

  const score = text(record.score);
  return {
    sessionId: text(record.session_id),
    updatedAt: text(record.updated_at),
    ticketId,
    ticketSubject: text(record.ticket_subject),
    ticketCreatedAt: text(record.ticket_created_at),
    ticketRequesterId: text(record.ticket_requester_id),
    reportDate: text(record.report_date),
    sessionNumber,
    sessionStartedAt: text(record.session_started_at),
    sessionLastMessageAt: text(record.session_last_message_at),
    sessionLastCustomerAt: text(record.session_last_customer_at),
    sessionFirstMessageId: text(record.session_first_message_id),
    sessionMessageCount: text(record.session_message_count),
    evaluationDueAt: text(record.evaluation_due_at),
    evaluatedAt: text(record.evaluated_at),
    score: score === "neutral" ? "satisfied" : score,
    reason: text(record.reason),
    status: text(record.monitoring_status),
    keyIssue: text(record.key_issue),
    issueType: text(record.issue_type),
    confidence: text(record.confidence),
    humanRequired: flag(record.human_required),
    followUpRequired: flag(record.follow_up_required),
    intentId: text(record.intent_id),
    customerIntent: text(record.intent_name),
    intentProduct: text(record.intent_product),
  };
}

/**
 * Normalize API rows and keep the latest copy of each unique session ID.
 * @returns {Array} Completed sessions ordered from newest to oldest.
 */
export function completedSessions(records) {
  const bySessionId = new Map();
  for (const record of records) {
    const session = sessionFromRecord(record);
    if (!session) continue;

    const key = session.sessionId;
    const previous = bySessionId.get(key);
    if (!previous || session.updatedAt > previous.updatedAt) {
      bySessionId.set(key, session);
    }
  }
  return [...bySessionId.values()].sort(compareSessionsNewestFirst);
}

/**
 * Keep each ticket's highest session number from the displayed page.
 * @returns {Array} One latest matching session per ticket.
 */
function latestTicketSessions(sessions) {
  const latestByTicket = new Map();
  for (const session of sessions) {
    const previous = latestByTicket.get(session.ticketId);
    if (
      !previous ||
      session.sessionNumber > previous.sessionNumber ||
      (session.sessionNumber === previous.sessionNumber &&
        compareSessionsNewestFirst(session, previous) < 0)
    ) {
      latestByTicket.set(session.ticketId, session);
    }
  }

  return [...latestByTicket.values()];
}

export function satisfactionPercent(scores) {
  const scored = scores.satisfied + scores.unsatisfied;
  return scored ? Math.round((scores.satisfied / scored) * 100) : null;
}

/**
 * Calculate ticket totals, session totals, score counts, and the satisfaction percentage.
 * @returns {Object} The overview values for this page; the percentage is null if no sessions are scored.
 */
export function summarizeSessions(sessions) {
  const tickets = latestTicketSessions(sessions);
  const sessionScores = scoreCounts(sessions);
  const ticketScores = scoreCounts(tickets);
  return {
    tickets: tickets.length,
    sessions: sessions.length,
    satisfiedTickets: ticketScores.satisfied,
    ticketScores,
    sessionScores,
    estimatedSatisfactionPercent: satisfactionPercent(sessionScores),
  };
}
