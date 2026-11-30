import { createZendeskClient } from '../../api/zendesk/client/index.js';
import { fetchTimeZones, fetchBusinessHoursSchedule, fetchDynamicContentItem } from '../../api/zendesk/businessHours/index.js';
import { logStage, measureStage, safeErrorMetadata } from '../../common/utils/timingLogger/index.js';
import { getResponseBudget, runWithDeadline } from '../../common/utils/responseBudget/index.js';
import { customerMessages } from '../../lib/message/index.js';

const DYNAMIC_CONTENT_ITEM_ID = process.env.ZENDESK_SCHEDULE_DYNAMIC_CONTENT_ID || process.env.DYNAMIC_CONTENT_ITEM_ID;
const BUSINESS_HOURS_SCHEDULE_ID = process.env.ZENDESK_BUSINESS_HOURS_SCHEDULE_ID;
const MINUTES_PER_DAY = 24 * 60;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MINUTES_PER_WEEK = WEEKDAYS.length * MINUTES_PER_DAY;
const SCHEDULE_REPLY_TIMEOUT_MS = 5_000;

// Cache the Zendesk time_zone name -> IANA name lookup (from /time_zones.json)
// so we don't hit that endpoint on every single business-hours check.
let timeZoneMapCache = null;

/**
 * Cache Zendesk's time-zone names and their IANA equivalents for business-hours checks.
 * @returns {Promise<Map>} The process-local time-zone lookup.
 */
async function getTimeZoneMap() {
  if (timeZoneMapCache) {
    logStage('zendesk.timezone_cache', { outcome: 'hit' });

    return timeZoneMapCache;
  }

  logStage('zendesk.timezone_cache', { outcome: 'miss' });

  const client = await createZendeskClient();
  const { data } = await measureStage('zendesk.timezones', () => fetchTimeZones(client));
  const timeZones = data?.time_zones || [];

  timeZoneMapCache = new Map(timeZones.map(timeZone => [timeZone.name, timeZone.iana_name]));

  return timeZoneMapCache;
}

async function resolveIanaTimeZone(zendeskTimeZoneName) {
  const map = await getTimeZoneMap();

  return map.get(zendeskTimeZoneName) || zendeskTimeZoneName;
}

/**
 * Read the configured Zendesk schedule and require its existing intervals.
 * @param {Object} options - Optional cancellation signal and request timeout.
 * @returns {Promise<Object>} The schedule; rejects for missing configuration or empty intervals.
 */
async function getBusinessHoursSchedule(options = {}) {
  const scheduleId = BUSINESS_HOURS_SCHEDULE_ID;
  if (!scheduleId) {
    throw new Error('Zendesk Business Hours schedule ID is not configured');
  }

  const client = await createZendeskClient(options);
  options.signal?.throwIfAborted();
  const { data } = await measureStage('zendesk.business_hours_schedule', () => fetchBusinessHoursSchedule(client, scheduleId, options));
  const schedule = data?.schedule;
  if (typeof schedule?.time_zone !== 'string' || !schedule.time_zone.trim() ||
    !Array.isArray(schedule.intervals) || !schedule.intervals.length) {
    throw new Error('Zendesk business-hours schedule is missing a time zone or intervals');
  }

  const intervals = schedule.intervals.map(interval => {
    const start = interval?.start_time;
    const day = Math.floor(start / MINUTES_PER_DAY);
    // Zendesk permits 0 or 10080 for the end of Saturday at midnight.
    const end = day === 6 && interval?.end_time === 0 ? MINUTES_PER_WEEK : interval?.end_time;
    if (!Number.isInteger(start) || start < 0 || start >= MINUTES_PER_WEEK ||
      !Number.isInteger(end) || end <= start || end > (day + 1) * MINUTES_PER_DAY) {
      throw new Error('Zendesk business-hours schedule contains an invalid interval');
    }
    return { start_time: start, end_time: end };
  });
  return { ...schedule, time_zone: schedule.time_zone.trim(), intervals };
}

function formatClock(minutes) {
  const hour = Math.floor(minutes / 60);
  const minute = String(minutes % 60).padStart(2, '0');
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
}

function formatWeeklySchedule(schedule) {
  const shifts = WEEKDAYS.map(() => []);
  for (const interval of schedule.intervals) {
    const day = Math.floor(interval.start_time / MINUTES_PER_DAY);
    const dayStart = day * MINUTES_PER_DAY;
    shifts[day].push({ start: interval.start_time - dayStart, end: interval.end_time - dayStart });
  }

  const groups = [];
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    const hours = shifts[day].sort((a, b) => a.start - b.start).map(({ start, end }) => {
      if (start === 0 && end === MINUTES_PER_DAY) return 'Open all day';
      const endTime = end === MINUTES_PER_DAY ? 'midnight' : formatClock(end);
      return `${formatClock(start)} to ${endTime}`;
    }).join(', ') || 'Closed';

    if (groups.at(-1)?.hours === hours) groups.at(-1).lastDay = WEEKDAYS[day];
    else groups.push({ firstDay: WEEKDAYS[day], lastDay: WEEKDAYS[day], hours });
  }

  const lines = groups.map(({ firstDay, lastDay, hours }) =>
    `- ${firstDay === lastDay ? firstDay : `${firstDay}–${lastDay}`}, ${hours}`).join('\n');
  return customerMessages.supportHours(schedule.time_zone, lines);
}

/** Give the customer the configured recurring schedule directly from Zendesk. */
export async function getBusinessHoursReply() {
  const budget = getResponseBudget();
  try {
    const schedule = await runWithDeadline(
      options => getBusinessHoursSchedule(options),
      { signal: budget?.signal, timeoutMs: Math.min(SCHEDULE_REPLY_TIMEOUT_MS, budget?.remaining() ?? Infinity),
        stage: 'zendesk.support_hours_reply', timeoutCode: 'ZENDESK_SCHEDULE_TIMEOUT' }
    );
    return formatWeeklySchedule(schedule);
  } catch (error) {
    logStage('zendesk.support_hours_unavailable', safeErrorMetadata(error));
    return customerMessages.supportHoursUnavailable;
  }
}

/**
 * Convert a date to the schedule's local weekday and minute offset.
 * @param {Date} date - Time to compare with the configured schedule.
 * @param {string} timeZone - IANA time-zone name.
 * @returns {number|null} Minutes since Sunday midnight, or null for an invalid time zone.
 */
function getMinutesSinceWeekStart(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'long',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23'
    }).formatToParts(date);

    const dateParts = {};
    for (const part of parts) {
      dateParts[part.type] = part.value;
    }

    const weekdayIndex = WEEKDAYS.indexOf(dateParts.weekday);
    if (weekdayIndex === -1) {
      return null;
    }

    const hours = parseInt(dateParts.hour, 10);
    const minutes = parseInt(dateParts.minute, 10);

    return weekdayIndex * MINUTES_PER_DAY + hours * 60 + minutes;
  } catch (error) {
    console.error('Unable to resolve time zone for business hours check:', error.message);

    return null;
  }
}

/**
 * Check whether a date falls within one of the schedule's local-time intervals.
 * @param {Object} schedule - Zendesk business-hours schedule.
 * @param {Date} date - Time to compare with the configured schedule.
 * @returns {Promise<boolean>} Whether the date is inside business hours.
 */
async function isWithinScheduleIntervals(schedule, date) {
  const ianaTimeZone = await resolveIanaTimeZone(schedule.time_zone);
  const currentMinutes = getMinutesSinceWeekStart(date, ianaTimeZone);

  if (currentMinutes === null) {
    throw new Error('Business-hours time zone could not be resolved');
  }

  return schedule.intervals.some(({ start_time, end_time }) => currentMinutes >= start_time && currentMinutes < end_time);
}

/**
 * Select the active default or first active Zendesk timing-message variant.
 * @returns {Promise<string>} Trimmed message content; rejects if no valid variant exists.
 */
async function getUnavailableMessageFromDynamicContent() {
  const client = await createZendeskClient();
  const itemId = DYNAMIC_CONTENT_ITEM_ID;

  if (!itemId) {
    throw new Error('Zendesk Dynamic Content item ID is not configured');
  }

  const { data } = await measureStage('zendesk.unavailable_message', () => fetchDynamicContentItem(client, itemId));
  const variants = data?.item?.variants || [];
  const variant = variants.find(item => item.default && item.active) || variants.find(item => item.active);

  if (!variant?.content?.trim()) {
    throw new Error(`Dynamic Content item ${itemId} has no active timing content`);
  }

  return variant.content.trim();
}

/**
 * Check agent availability and preserve the existing outside-hours fallback on API failures.
 * @param {Date} date - Time to compare with the configured schedule.
 * @param {Object} options - includeMessage controls the optional dynamic-content request.
 * @returns {Promise<Object>} withinHours and the unavailable message when applicable.
 */
export async function isWithinBusinessHours(date = new Date(), { includeMessage = true } = {}) {
  try {
    const schedule = await getBusinessHoursSchedule();
    const withinHours = await isWithinScheduleIntervals(schedule, date);
    const message = withinHours || !includeMessage ? null : await getBusinessHoursUnavailableMessage();

    return { withinHours, message, verified: true };
  } catch (error) {
    console.error('Unable to check agent availability from Business Hours:', error.message);
    const message = includeMessage ? await getBusinessHoursUnavailableMessage() : null;

    return { withinHours: false, message, verified: false };
  }
}

/**
 * Load the configured dynamic-content message or use the existing environment fallback.
 * @returns {Promise<string>} The message shown when human support is unavailable.
 */
async function getBusinessHoursUnavailableMessage() {
  const fallbackMessage = process.env.BUSINESS_HOURS_UNAVAILABLE_MESSAGE || customerMessages.outsideHours;

  try {
    return await getUnavailableMessageFromDynamicContent();
  } catch (error) {
    console.error('Unable to fetch Dynamic Content unavailable message:', error.message);

    return fallbackMessage;
  }
}
