import { createHash } from 'node:crypto';
import { isOfficialCustomerUrl } from '../../../common/messaging/officialLinks/index.js';
import { isThinkingStatusText } from '../../../common/messaging/thinking/index.js';

const CONVERSATION_EVENT_TYPES = ['Messaging::ConversationMessage', 'Comment'];
const CUSTOMER_AUTHOR_TYPES = ['end-user', 'user', 'customer'];
const BOT_AUTHOR_SUBTYPES = ['ai', 'bot'];
const DUPLICATE_MESSAGE_WINDOW_MS = 10_000;
const DUPLICATE_MESSAGE_LOOKBACK = 3;

/**
 * Read the Sunshine message identity from Zendesk's namespaced conversation-log reference.
 * @param {Object} event - Raw ticket conversation event.
 * @returns {string|null} Messaging identity, without confusing it with the separate log event ID.
 */
function sunshineMessageId(event) {
  if (event.type !== 'Messaging::ConversationMessage' || typeof event.reference !== 'string') return null;
  return /^zen:sunco:conversation_message:([^:\s]{1,128})$/.exec(event.reference)?.[1] || null;
}

/**
 * Collect message anchors for one bounded SQL lookup of this ticket's confirmed transfers.
 * @param {Array<Object>} events - Raw ticket conversation events.
 * @returns {Array<string>} Unique Sunshine message IDs.
 */
export function conversationMessageIds(events) {
  return [...new Set(events.map(sunshineMessageId).filter(Boolean))];
}

/**
 * Extract readable text from the supported Zendesk conversation content shapes.
 * @param {Object} event - Sunshine webhook event.
 * @returns {string} Message text used for session evidence.
 */
function messageText(event) {
  const content = event.content || {};
  const attachmentPlaceholder = content.media_url || content.mediaUrl || event.attachments?.length ? '[attachment shared]' : '';
  const formPlaceholder = content.type === 'formResponse' ? '[form submitted]' : '';
  const rawText = content.text || content.body || content.markdownText || content.alt_text || attachmentPlaceholder || formPlaceholder;

  return String(rawText)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve customer, bot, or agent authors using the existing event and requester rules.
 * @param {Object} event - Sunshine webhook event.
 * @param {string|number} requesterId - Zendesk customer requester ID.
 * @returns {string|null} The normalized speaker, or null for unsupported events.
 */
function speakerFor(event, requesterId) {
  const author = event.author || {};
  const authorType = String(author.type || '').toLowerCase();
  const authorSubtypes = author.subtypes || [];
  const sourceType = String(event.source?.type || '').toLowerCase();
  const isBotAuthor =
    authorType === 'bot' ||
    authorSubtypes.some(value => BOT_AUTHOR_SUBTYPES.includes(String(value).toLowerCase())) ||
    sourceType.includes('bot');

  if (isBotAuthor) {
    return 'Bot';
  }

  if (authorSubtypes.some(value => String(value).toLowerCase() === 'agent')) return 'Agent';

  // Our Sunshine client posts replies as author.type="business".
  if (authorType === 'business') {
    return 'Bot';
  }

  const isSunshineSystemMessage =
    authorType === 'system' &&
    process.env.SUNSHINE_INTEGRATION_ID &&
    String(event.source?.integration_id) === process.env.SUNSHINE_INTEGRATION_ID;
  // Zendesk's conversation log records messages sent through the Conversations
  // API as system authors and does not always include the integration ID.
  const isConversationsApiMessage = authorType === 'system' && sourceType === 'api:conversations';
  if (isSunshineSystemMessage || isConversationsApiMessage) {
    return 'Bot';
  }

  if (CUSTOMER_AUTHOR_TYPES.includes(authorType)) {
    return 'Customer';
  }

  if (authorType === 'agent') {
    return 'Agent';
  }

  const supportId = author['zen:support:user_id'] ?? author.zen?.support?.user_id ?? author.user_id;
  if (supportId != null && String(supportId) === String(requesterId)) {
    return 'Customer';
  }

  return null;
}

/**
 * Detect a recent repeated message from the same speaker.
 * @param {Array<Object>} messages - Previously normalized messages.
 * @param {Object} message - Message to compare by speaker, text, and timestamp.
 * @param {number} index - Position limiting the lookback to earlier messages.
 * @returns {boolean} Whether a matching message falls within the duplicate window.
 */
function findDuplicateMessage(messages, message) {
  return messages.slice(-DUPLICATE_MESSAGE_LOOKBACK).find(previous =>
      previous.speaker === message.speaker &&
      previous.text === message.text &&
      message.at - previous.at <= DUPLICATE_MESSAGE_WINDOW_MS &&
      // Two real bot messages can have identical text and different actions.
      !(message.speaker === 'Bot' && previous.sunshineMessageId && message.sunshineMessageId));
}

export function monitoringLinkButtons(actions) {
  if (!Array.isArray(actions)) return [];
  return actions
    .filter(action => action?.type === 'link' && typeof action.uri === 'string' &&
      (isOfficialCustomerUrl(action.uri, 'mr-brand') || isOfficialCustomerUrl(action.uri, 'comfort-zone')))
    .map(action => ({ type: 'link', text: String(action.text || '').slice(0, 80), uri: action.uri }))
    .slice(0, 3);
}

function botFileAttachments(event) {
  const content = event.content || {};
  const file = content.type === 'file' && (content.mediaUrl || content.media_url) ? [content] : [];
  return [...file, ...(Array.isArray(event.attachments) ? event.attachments : [])].flatMap(attachment => {
    const name = String(attachment?.file_name || attachment?.fileName || attachment?.name || '').slice(0, 150);
    const mediaType = String(attachment?.content_type || attachment?.mediaType || '').slice(0, 100);
    return /\.(?:pdf|docx?|txt)$/i.test(name) || /^application\/(?:pdf|msword|vnd\.openxmlformats-officedocument)/i.test(mediaType)
      ? [{ name, media_type: mediaType }] : [];
  }).slice(0, 3);
}

/**
 * Filter, deduplicate, and order readable conversation events for session detection.
 * @param {Array<Object>} events - Conversation or webhook events.
 * @param {string|number} requesterId - Zendesk customer requester ID.
 * @returns {Array<Object>} Normalized timestamped messages with their existing speaker labels.
 */
export function normalizeConversationEvents(events, requesterId) {
  const seenIds = new Set();
  const messages = [];

  for (const event of events || []) {
    if (!CONVERSATION_EVENT_TYPES.includes(event.type)) {
      continue;
    }

    if (event.public === false || event.metadata?.public === false || event.metadata?.is_public === false) {
      continue;
    }

    const at = Date.parse(event.created_at || event.received_at);
    const speaker = speakerFor(event, requesterId);
    const text = messageText(event);

    if (!Number.isFinite(at) || !speaker || !text) {
      continue;
    }

    const isAutomatedNotification = /^(conversation with web user|this is an automated|ticket #\d+|notification)$/i.test(text);
    if (isAutomatedNotification) {
      continue;
    }
    // "Looking into that…" status lines are progress indicators, not bot answers to evaluate.
    if (speaker === 'Bot' && isThinkingStatusText(text)) {
      continue;
    }

    const id = String(event.reference || event.id || `${at}:${speaker}:${text}`);
    if (seenIds.has(id)) {
      continue;
    }

    seenIds.add(id);
    const messageId = sunshineMessageId(event);
    const linkButtons = speaker === 'Bot' ? monitoringLinkButtons(event.content?.actions) : [];
    const fileAttachments = speaker === 'Bot' ? botFileAttachments(event) : [];
    messages.push({
      id, at, speaker, text,
      ...(messageId && { sunshineMessageId: messageId }),
      ...(linkButtons.length > 0 && { linkButtons }),
      ...(fileAttachments.length > 0 && { fileAttachments })
    });
  }

  messages.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  const unique = [];
  for (const message of messages) {
    const duplicate = findDuplicateMessage(unique, message);
    if (!duplicate) {
      unique.push(message);
    } else if (message.speaker === 'Bot' && message.sunshineMessageId) {
      // A Comment can mirror the original message. Preserve its join key and
      // actions even when Zendesk logged the Comment first.
      duplicate.sunshineMessageId = message.sunshineMessageId;
      if (message.linkButtons) duplicate.linkButtons = message.linkButtons;
      if (message.fileAttachments) duplicate.fileAttachments = message.fileAttachments;
    }
  }
  return unique;
}

/**
 * Group customer-led messages by the existing idle gap while retaining their bot or agent replies.
 * @param {Array<Object>} messages - Normalized conversation messages.
 * @param {number} idleMs - Idle gap defining a new session.
 * @returns {Array<Object>} Detected sessions with their timeline and message metadata.
 */
export function detectMonitoringSessions(messages, idleMs) {
  if (!Number.isFinite(idleMs) || idleMs <= 0) {
    throw new Error('Invalid monitoring idle period');
  }

  const sessions = [];
  let currentMessages = [];
  let lastCustomerAt = null;

  const finishCurrentSession = () => {
    const firstCustomerIndex = currentMessages.findIndex(message => message.speaker === 'Customer');
    if (firstCustomerIndex < 0) {
      return;
    }

    const sessionMessages = currentMessages.slice(firstCustomerIndex);
    const customerMessages = sessionMessages.filter(message => message.speaker === 'Customer');

    sessions.push({
      number: sessions.length + 1,
      startedAt: sessionMessages[0].at,
      lastMessageAt: sessionMessages.at(-1).at,
      lastCustomerAt: customerMessages.at(-1).at,
      firstMessageId: sessionMessages[0].id,
      messages: sessionMessages
    });
  };

  for (const message of messages) {
    // A later email/agent reply must not retroactively escalate a quiet AI
    // session. Unprompted messages outside that session's idle window cannot
    // establish a new customer-led session either.
    if (message.speaker !== 'Customer' && lastCustomerAt !== null && message.at - lastCustomerAt >= idleMs) {
      finishCurrentSession();
      currentMessages = [];
      lastCustomerAt = null;
    }
    // A new customer message after the idle window starts another assessment,
    // even if the bot posted a message between those customer messages.
    const startsNewSession = message.speaker === 'Customer' && lastCustomerAt !== null && message.at - lastCustomerAt >= idleMs;

    if (startsNewSession) {
      finishCurrentSession();
      currentMessages = [];
    }

    currentMessages.push(message);
    if (message.speaker === 'Customer') {
      lastCustomerAt = message.at;
    }
  }

  if (currentMessages.length) {
    finishCurrentSession();
  }

  return sessions;
}

export function monitoringSessionId(ticketId, session) {
  // Stable across repeated polls; a ticket can have multiple monitoring sessions.
  return `ai-monitor:v2:${ticketId}:${session.firstMessageId}`.slice(0, 255);
}

/** Find the first verified handoff, including one that occurred between customer sessions. */
export function escalatedMonitoringSession(sessions, messages, events, transfers, idleMs) {
  const eventTimes = new Map();
  for (const event of events) {
    const id = sunshineMessageId(event);
    if (id) eventTimes.set(id, Date.parse(event.created_at || event.received_at));
  }
  const handoffs = messages.filter(message => message.speaker === 'Agent')
    .map(message => ({ at: message.at, id: `agent:${message.id}`, message }));
  for (const transfer of transfers) {
    if (!transfer.transfer_started_at || !transfer.confirmed_at) continue;
    const startedAt = new Date(transfer.transfer_started_at).getTime();
    const confirmedAt = new Date(transfer.confirmed_at).getTime();
    if (!Number.isFinite(startedAt) || !Number.isFinite(confirmedAt) || confirmedAt < startedAt) continue;
    const sourceAt = eventTimes.get(transfer.source_message_id);
    const formAt = eventTimes.get(transfer.form_message_id);
    const anchorAt = Number.isFinite(sourceAt) ? sourceAt : formAt;
    if (!Number.isFinite(anchorAt)) continue;
    handoffs.push({
      id: `transfer:${transfer.source_message_id || transfer.form_message_id}`,
      at: Math.max(confirmedAt, anchorAt),
      sourceAt
    });
  }

  const firstHandoff = handoffs.filter(handoff => handoff.at >= sessions[0]?.startedAt)
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))[0];
  if (!firstHandoff) return null;

  const inSession = sessions.find((session, index) => {
    if (firstHandoff.message) return session.messages.includes(firstHandoff.message);
    const end = Math.min(sessions[index + 1]?.startedAt ?? Infinity, session.lastCustomerAt + idleMs);
    return firstHandoff.at >= session.startedAt && firstHandoff.at < end &&
      (!Number.isFinite(firstHandoff.sourceAt) || firstHandoff.sourceAt >= session.startedAt);
  });
  if (inSession) return { ...inSession, confirmedHandoff: true };

  const previousSessions = sessions.filter(session => session.startedAt <= firstHandoff.at);
  const lastCustomer = messages.findLast(message => message.speaker === 'Customer' && message.at <= firstHandoff.at);
  return {
    firstMessageId: `handoff:${createHash('sha256').update(firstHandoff.id).digest('hex')}`,
    number: previousSessions.length + 1,
    startedAt: firstHandoff.at,
    lastMessageAt: firstHandoff.at,
    lastCustomerAt: lastCustomer.at,
    messages: firstHandoff.message ? [firstHandoff.message] : [],
    confirmedHandoff: true
  };
}

/**
 * Recognize confirmed transfer evidence or public human replies in this session.
 * @param {Object} session - The target detected session.
 * @returns {boolean} Whether automated scoring should be skipped for this session.
 */
export function isEscalatedMonitoringSession(session) {
  return session.confirmedHandoff === true || session.messages.some(message => message.speaker === 'Agent');
}
