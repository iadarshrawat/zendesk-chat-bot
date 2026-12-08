// js/: display helpers. This file formats shared labels, missing values, and timestamps
// in the agent's Zendesk time zone (UTC until it is known). Report dates stay UTC.
function createTimestampFormatter(timeZone) {
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
    timeZoneName: "short",
  });
}

let timestampFormatter = createTimestampFormatter("UTC");

/**
 * Show timestamps in the agent's time zone; an unknown or invalid zone keeps UTC.
 * @param {string} timeZone - IANA time zone name, such as America/New_York.
 * @returns {boolean} Whether the requested zone is now used.
 */
export function setDisplayTimeZone(timeZone) {
  try {
    timestampFormatter = createTimestampFormatter(String(timeZone || "UTC"));
    return true;
  } catch {
    timestampFormatter = createTimestampFormatter("UTC");
    return false;
  }
}

/**
 * Display a freely named customer intent without replacing it with a fixed category.
 * @returns {string} The canonical intent name, or the unclassified-session label.
 */
export function formatCustomerIntent(value) {
  return String(value || "").trim() || "Intent not detected";
}

/**
 * Replace underscores with spaces and capitalize the first letter.
 * @returns {string} A readable label, or the supplied fallback when the value is empty.
 */
export function formatLabel(value, fallback = "Not recorded") {
  if (!value) return fallback;
  const label = String(value).replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Format booleans and missing fields for the session detail dialog.
 * @returns {string} Yes, No, Not recorded, or the original value as text.
 */
export function formatValue(value) {
  if (value === true) return "Yes";
  if (value === false) return "No";
  if (value === "" || value == null) return "Not recorded";
  return String(value);
}

/**
 * Format a date in the display time zone, with its zone abbreviation, across the dashboard.
 * @returns {string} A timestamp such as "7 Dec 2026, 13:45 EST", Not recorded, or the original invalid text.
 */
export function formatTimestamp(value) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return timestampFormatter.format(date);
}
