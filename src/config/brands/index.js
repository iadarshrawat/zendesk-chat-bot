import 'dotenv/config';
import { normalizeKnowledgeKey } from '../../common/rag/normalization/index.js';
import { PRODUCT_PORTFOLIO, PORTFOLIO_SOURCE_URL } from '../productPortfolio/index.js';

const DEFAULT_AVATAR_URLS = Object.freeze({
  'mr-brand': 'https://mrbrands.com/favicon.png',
  'comfort-zone': 'https://cdn.shopify.com/s/files/1/1555/0115/files/favicon_32x32_384d04b8-9c4d-4a47-be64-8dbac401c027.png?v=1773162446'
});

function normalizeAvatarUrl(value) {
  if (value === '' || value == null) return '';
  try {
    const url = new URL(value);
    if (typeof value !== 'string' || url.protocol !== 'https:' || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    throw new TypeError('Brand avatarUrl must be an HTTPS image URL without credentials');
  }
}

function compactStrings(values) {
  const nonEmptyValues = values.map(value => String(value || '').trim()).filter(Boolean);

  return [...new Set(nonEmptyValues)];
}

/**
 * Validate a support mode and its promised follow-up window.
 * @param {Object} policy - live/follow_up mode and a positive whole number of hours.
 * @returns {Object} An immutable support policy; invalid settings fail startup.
 */
function readSupportPolicy({ mode, followUpHours }) {
  const normalizedMode = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (!['live', 'follow_up'].includes(normalizedMode)) {
    throw new Error('BOT_SUPPORT_MODE / supportMode must be live or follow_up');
  }
  const hours =
    typeof followUpHours === 'number' || (typeof followUpHours === 'string' && followUpHours.trim()) ? Number(followUpHours) : NaN;
  if (!Number.isSafeInteger(hours) || hours <= 0) {
    throw new Error('BOT_FOLLOW_UP_HOURS / followUpHours must be a positive whole number');
  }
  return Object.freeze({ mode: normalizedMode, followUpHours: hours });
}

const DEFAULT_SUPPORT_POLICY = readSupportPolicy({
  mode: process.env.BOT_SUPPORT_MODE?.trim() || 'live',
  followUpHours: process.env.BOT_FOLLOW_UP_HOURS?.trim() || 24
});

/** A customer-callable support number (7-15 digits, common punctuation), or '' when unset or malformed. */
function normalizeSupportPhone(value) {
  const phone = typeof value === 'string' ? value.trim() : '';
  const digits = phone.replace(/\D/g, '').length;
  return /^[+\d\s().-]{7,30}$/.test(phone) && digits >= 7 && digits <= 15 ? phone : '';
}

/**
 * Build an immutable brand definition with unique aliases and widget IDs.
 * @param {Object} options - Brand routing, instructions and optional support-policy overrides.
 * @returns {Object} The normalized brand definition.
 */
function buildBrand({
  key,
  displayName,
  aliases = [],
  widgetIds = [],
  widgetEnvName,
  instructions = '',
  servicePolicy = '',
  supportPhone = '',
  officialDomains = [],
  avatarUrl = DEFAULT_AVATAR_URLS[key] || '',
  supportMode = DEFAULT_SUPPORT_POLICY.mode,
  followUpHours = DEFAULT_SUPPORT_POLICY.followUpHours
}) {
  return Object.freeze({
    key,
    displayName,
    widgetEnvName,
    instructions,
    servicePolicy: typeof servicePolicy === 'string' ? servicePolicy : '',
    supportPhone: normalizeSupportPhone(supportPhone),
    avatarUrl: normalizeAvatarUrl(avatarUrl),
    officialDomains: Object.freeze(officialDomains.map(domain => domain.trim().toLowerCase())),
    supportPolicy: readSupportPolicy({ mode: supportMode, followUpHours }),
    aliases: compactStrings([key, displayName, ...aliases]),
    widgetIds: compactStrings(widgetIds)
  });
}

/**
 * Canonical support brands. Product manufacturer/label names belong to product
 * metadata and must never be used to change the Zendesk conversation's brand
 * partition.
 */
const LEGACY_BRANDS = [
  buildBrand({
    key: 'mr-brand',
    displayName: process.env.SUPPORT_NAME_MR_BRAND?.trim() || 'Mr Brand',
    aliases: ['Mr. Brand', 'Mr Brands', 'Mr. Brands', 'Mr. Brands LLC'],
    widgetIds: [process.env.WIDGET_ID_MR_BRAND],
    widgetEnvName: 'WIDGET_ID_MR_BRAND',
    supportPhone: process.env.SUPPORT_PHONE_MR_BRAND
  }),
  buildBrand({
    key: 'comfort-zone',
    displayName: process.env.SUPPORT_NAME_COMFORT_ZONE?.trim() || 'Comfort Zone',
    aliases: ['ComfortZone', 'Comfort Zone Products'],
    widgetIds: [process.env.WIDGET_ID_COMFORT_ZONE],
    widgetEnvName: 'WIDGET_ID_COMFORT_ZONE',
    supportPhone: process.env.SUPPORT_PHONE_COMFORT_ZONE
  })
];

/**
 * Load optional tenant routing and business instructions, preserving legacy environment settings when absent.
 * @returns {Array<Object>} Validated immutable brands; malformed or ambiguous configuration fails startup.
 */
function configuredBrands() {
  if (!process.env.SUPPORT_BRANDS_JSON?.trim()) return LEGACY_BRANDS;
  let brands;
  try {
    brands = JSON.parse(process.env.SUPPORT_BRANDS_JSON);
  } catch {
    throw new Error('SUPPORT_BRANDS_JSON must be a valid JSON array');
  }
  if (!Array.isArray(brands) || !brands.length) throw new Error('SUPPORT_BRANDS_JSON requires at least one brand');
  return brands.map(brand => {
    if (
      !brand ||
      typeof brand.key !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(brand.key) ||
      typeof brand.displayName !== 'string' ||
      !brand.displayName.trim() ||
      !Array.isArray(brand.widgetIds) ||
      !brand.widgetIds.length ||
      !brand.widgetIds.every(id => typeof id === 'string' && id.trim()) ||
      (brand.aliases != null && (!Array.isArray(brand.aliases) || !brand.aliases.every(alias => typeof alias === 'string'))) ||
      (brand.instructions != null && typeof brand.instructions !== 'string') ||
      (brand.servicePolicy != null && typeof brand.servicePolicy !== 'string') ||
      (brand.supportPhone != null && typeof brand.supportPhone !== 'string') ||
      (brand.officialDomains != null && (!Array.isArray(brand.officialDomains) ||
        !brand.officialDomains.every(domain => typeof domain === 'string' && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain.trim()))))
    ) {
      throw new Error('Each configured brand requires a canonical key, displayName, widgetIds and optional aliases/instructions');
    }
    return buildBrand({ ...brand, displayName: brand.displayName.trim(), widgetEnvName: `SUPPORT_BRANDS_JSON (${brand.key})` });
  });
}

const SUPPORT_BRANDS = Object.freeze(configuredBrands());

/**
 * Resolve an existing brand name or key against the configured support brands.
 * @param {*} value - Input value being inspected or normalized.
 * @returns {Object|null} The matching support brand, or null.
 */
export function resolveSupportBrand(value) {
  const key = normalizeKnowledgeKey(value, '');
  if (!key) {
    return null;
  }

  return SUPPORT_BRANDS.find(brand => brand.key === key || brand.aliases.some(alias => normalizeKnowledgeKey(alias, '') === key)) || null;
}

/**
 * Business-approved service policy text (returns, warranty steps, parts) used as
 * citable evidence. Per-brand `servicePolicy` in SUPPORT_BRANDS_JSON wins over
 * BOT_SERVICE_POLICY. Empty means the bot has no policy evidence beyond the knowledge base.
 * @param {string} brand - Canonical tenant key, display name or configured alias.
 * @returns {string} Policy text, bounded in size.
 */
export function getServicePolicy(brand) {
  const supportBrand = resolveSupportBrand(brand);
  const text = supportBrand?.servicePolicy?.trim() || process.env.BOT_SERVICE_POLICY?.trim() || '';
  return text.replace(/\\n/g, '\n').slice(0, 4000);
}

/**
 * The support phone number customers may call, if the business configured one
 * (per-brand supportPhone / SUPPORT_PHONE_<BRAND>, else BOT_SUPPORT_PHONE). Never guessed.
 * @param {string} brand - Canonical tenant key, display name or configured alias.
 * @returns {string} The configured number, or ''.
 */
export function getSupportPhone(brand) {
  return resolveSupportBrand(brand)?.supportPhone || normalizeSupportPhone(process.env.BOT_SUPPORT_PHONE);
}

/** Canonical keys of every configured support brand (for startup warm-up and checks). */
export function supportBrandKeys() {
  return SUPPORT_BRANDS.map(brand => brand.key);
}

/** The dedicated Comfort Zone widget supports this manufacturer exclusively. */
export function getExclusiveProductManufacturer(brand) {
  return resolveSupportBrand(brand)?.key === 'comfort-zone' ? 'Comfort Zone' : null;
}

/**
 * Return the configured tenant's business instructions, falling back to shared context.
 * @param {string} brand - Canonical tenant key, display name or configured alias.
 * @returns {string} Business context used by planning and answer prompts.
 */
export function getSupportContext(brand) {
  const supportBrand = resolveSupportBrand(brand);
  const configuredContext = supportBrand?.instructions?.trim() || process.env.BOT_CONTEXT?.trim() || '';
  const portfolioContext = supportBrand?.key === 'mr-brand'
    ? 'Mr Brand is an umbrella support business covering more than ten product/manufacturer brands. There is no fixed short list of supported manufacturers. Catalog manufacturer names and example products are not an exhaustive support boundary. Handle public product questions for the requested manufacturer even when its records are absent from the local catalog; use insufficient/knowledge when evidence is missing so web research can run. Manufacturer names identify products within the Mr Brand support context and must not switch the conversation to another support tenant. Do not infer a specific commercial affiliation merely from a web result.'
    : '';

  const verifiedPortfolio = supportBrand?.key === 'mr-brand'
    ? `The Mr Brands Brands page (${PORTFOLIO_SOURCE_URL}) lists: ${PRODUCT_PORTFOLIO.map(item => item.name).join(', ')}. Public manufacturer catalogs supplement the configured support catalog. A manufacturer_range listing establishes product identity and its explicit facts, but does not establish Mr Brands distribution, stock, parts availability, warranty eligibility or authority to service the item. Public listing sources are not manuals or SDS documents. Preserve provenance and variant applicability; research missing specifications or manuals. The portfolio list is not an exhaustive support boundary.`
    : '';
  const exclusiveScope = getExclusiveProductManufacturer(brand)
    ? 'This widget supports ONLY Comfort Zone products, including its heaters, fans, air conditioners, air purifiers, humidifiers, dehumidifiers and any other Comfort Zone appliance, their documents, troubleshooting, parts and warranty questions. A model number beginning with CZ is a Comfort Zone product. A product type alone (for example "air purifier" or "fireplace heater") never means another manufacturer. This manufacturer restriction takes precedence over any shared umbrella-business portfolio context. Other manufacturers are outside this widget\'s product support scope even if they belong to Mr Brands. Politely explain this boundary and invite a Comfort Zone product question; do not research, recommend, troubleshoot or prepare warranty claims for another manufacturer. For mixed requests, help with the Comfort Zone portion only. Company/contact questions about Comfort Zone remain in scope. An unlisted or unclear model is not proof of another manufacturer: clarify only the essential identity or research Comfort Zone official sources, and continue known Comfort Zone cases across follow-ups and corrections.'
    : '';
  return [configuredContext, portfolioContext, verifiedPortfolio, exclusiveScope].filter(Boolean).join('\n\n');
}

/**
 * Select a widget's support policy, using global defaults when no brand is mapped.
 * @param {string} widgetId - Zendesk conversation brand ID; knowledge routing remains separate and strict.
 * @returns {Object} Immutable mode and follow-up hours for a new handoff attempt.
 */
export function getSupportPolicy(widgetId) {
  const id = String(widgetId || '').trim();
  return SUPPORT_BRANDS.find(brand => brand.widgetIds.includes(id))?.supportPolicy || DEFAULT_SUPPORT_POLICY;
}

/**
 * Check whether any configured brand needs the existing live-support schedule.
 * @returns {boolean} True when at least one brand uses live support.
 */
export function hasLiveSupport() {
  return SUPPORT_BRANDS.some(brand => brand.supportPolicy.mode === 'live');
}

/**
 * Resolve a support brand and reject an unknown or missing brand identifier.
 * @param {*} value - Input value being inspected or normalized.
 * @returns {Object} The configured support brand; throws if it cannot be resolved.
 */
export function requireSupportBrand(value) {
  const brand = resolveSupportBrand(value);
  if (!brand) {
    const expectedBrands = SUPPORT_BRANDS.map(item => item.key).join(', ');
    throw new Error(`Unknown support brand: ${value || '(empty)'}. Expected one of: ${expectedBrands}`);
  }

  return brand;
}

/**
 * Resolve the support brand for a configured Zendesk widget ID.
 * @param {string} widgetId - Zendesk widget ID used for brand routing.
 * @returns {Object} The configured support brand; throws for unknown or ambiguous routing.
 */
export function getSupportBrandByWidgetId(widgetId) {
  const normalizedId = String(widgetId || '').trim();
  const matched = normalizedId ? SUPPORT_BRANDS.find(brand => brand.widgetIds.includes(normalizedId)) : null;
  if (matched) {
    return matched;
  }

  const error = new Error(normalizedId ? `Unmapped Zendesk conversation brandId: ${normalizedId}` : 'Zendesk conversation has no brandId');
  error.code = 'SUPPORT_BRAND_NOT_CONFIGURED';
  throw error;
}

/**
 * Find missing or conflicting widget IDs in the existing brand routing configuration.
 * @returns {Array<string>} Configuration errors that prevent reliable brand routing.
 */
function getBrandRoutingConfigurationErrors() {
  const errors = SUPPORT_BRANDS.filter(brand => brand.widgetIds.length === 0).map(brand => `${brand.widgetEnvName} is missing`);
  const owners = new Map();
  const aliasOwners = new Map();

  for (const brand of SUPPORT_BRANDS) {
    for (const alias of brand.aliases) {
      const name = normalizeKnowledgeKey(alias, '');
      if (aliasOwners.has(name) && aliasOwners.get(name) !== brand) errors.push('Support brand keys/names/aliases must be unique');
      aliasOwners.set(name, brand);
    }
    for (const widgetId of brand.widgetIds) {
      const existing = owners.get(widgetId);
      if (existing && existing !== brand.key) {
        errors.push(`Widget ID ${widgetId} is assigned to both ${existing} and ${brand.key}`);
      }
      owners.set(widgetId, brand.key);
    }
  }

  return errors;
}

/**
 * Stop startup when support-brand routing is missing or ambiguous.
 * @returns {void} Returns normally for valid routing; otherwise throws the configuration error.
 */
export function assertBrandRoutingConfigured() {
  const errors = getBrandRoutingConfigurationErrors();
  if (errors.length) {
    const error = new Error(`Support-brand routing is invalid: ${errors.join('; ')}`);
    error.code = 'SUPPORT_BRAND_ROUTING_INVALID';
    throw error;
  }
}
