import { createHash } from 'node:crypto';
import { stableStringify } from '../../utils/json/index.js';

const DOCUMENT_LINK_FIELDS = [
  'documentationUrl',
  'supportArticleUrls',
  'manualUrls',
  'safetyDataSheetUrls',
  'documentUrls',
  'documentLinks',
  'documentationLinkStatus'
];

const PRODUCT_FIELDS = [
  'productId',
  'alternateProductIds',
  'modelIds',
  'productName',
  'manufacturerBrand',
  'distributor',
  'provenance',
  'publicCatalogProvenance',
  'category',
  'productUse',
  'useCases',
  'materials',
  'colors',
  'price',
  'physicalForm',
  'flammability',
  'ingredients',
  'features',
  'description',
  'ragSummary',
  'specifications',
  'attributes',
  'warrantyMonths',
  'availability',
  'manualPaths',
  'safetyDataSheetPaths',
  ...DOCUMENT_LINK_FIELDS,
  'upc'
];

const IDENTITY_FIELDS = new Set(['productId', 'productName', 'modelIds', 'alternateProductIds', 'manufacturerBrand']);

// General discovery needs identities and practical selection facts. Detailed
// or constrained requests keep the full evidence so qualifiers are not lost.
// Keep typed links and their applicability metadata even in compact discovery
// evidence so a request for product links never depends on vector chunk ranking.
const DISCOVERY_FIELDS = new Set([
  ...IDENTITY_FIELDS,
  ...DOCUMENT_LINK_FIELDS,
  'provenance',
  'publicCatalogProvenance',
  'category',
  'productUse',
  'useCases',
  'features',
  'price'
]);
const DISCOVERY_FILTERS = new Set(['productName', 'manufacturerBrand', 'category', 'productUse']);

/**
 * Check whether a broad catalog query can use the compact discovery fields.
 * @param {Object} plan - Optional retrieval intent, filters, and support goal.
 * @returns {boolean|null|undefined} Whether discovery fields apply, or the absent plan value.
 */
function useDiscoveryFields(plan) {
  return (
    plan &&
    ['catalog', 'product_search'].includes(plan.intent) &&
    ['catalog', 'selection'].includes(plan.supportGoal) &&
    !plan.requiresProductIdentity &&
    !plan.requestedConstraints?.length &&
    !Object.entries(plan.filters || {}).some(([field, value]) => hasEvidenceValue(value) && !DISCOVERY_FILTERS.has(field))
  );
}

const SELECTION_GUIDANCE =
  'When no count is requested, normally give 3–5 supported options or fewer with one short practical reason each. Honor explicit quantities, complete-list requests and comparisons. Do not assume suitability, price, noise level, stock or unstated requirements; clarify only an essential missing detail. Disclose when results are a partial shortlist.';
const COMPLETE_ANSWER_GUIDANCE =
  'Answer the requested scope concisely. Preserve requested comparisons, complete-list requests, exact specifications, prerequisites, exceptions and applicable manual steps. Never shorten by omitting a necessary condition or instruction.';

function hasEvidenceValue(value) {
  return value != null && value !== '' && (typeof value !== 'object' || Object.keys(value).length > 0);
}

function renderProducts(products) {
  return products.map((product, index) => `[PRODUCT ${index + 1}] ${JSON.stringify(product)}`).join('\n');
}

/**
 * Identify repeated non-identity evidence values that save prompt space when shared.
 * @param {Array<Object>} products - Catalog or retrieved products.
 * @returns {Array<Array>} Repeated serialized values and their counts, ordered by size.
 */
function findSharedValues(products) {
  const valueCounts = new Map();

  /**
   * Count nested repeated evidence values without rewriting their original content.
   * @param {*} value - Input value being inspected or normalized.
   * @returns {void} Updates the enclosing shared-value counts.
   */
  function countValue(value) {
    const serialized = JSON.stringify(value);
    if (serialized?.length >= 100) {
      const entry = valueCounts.get(serialized) || { value, count: 0 };
      entry.count += 1;
      valueCounts.set(serialized, entry);
    }

    if (Array.isArray(value)) {
      value.forEach(countValue);
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(countValue);
    }
  }

  for (const product of products) {
    for (const [field, value] of Object.entries(product)) {
      if (!IDENTITY_FIELDS.has(field)) {
        countValue(value);
      }
    }
  }

  return [...valueCounts.entries()]
    .filter(([serialized, entry]) => entry.count > 1 && (entry.count - 1) * serialized.length > entry.count * 40 + 30)
    .sort((left, right) => right[0].length - left[0].length);
}

/**
 * Replace repeated non-identity evidence with reversible dictionary references.
 * @param {Array<Object>} products - Catalog or retrieved products.
 * @param {Map} sharedValueLookup - Exact values mapped to reversible evidence references.
 * @param {Set} usedReferences - Evidence dictionary entries used by the compact output.
 * @returns {Array<Object>} Compacted products with their identity fields preserved.
 */
function compactProducts(products, sharedValueLookup, usedReferences) {
  /**
   * Replace one repeated value and escape source data that uses reserved evidence keys.
   * @param {*} value - Input value being inspected or normalized.
   * @returns {*} A reversible compact representation of the value.
   */
  function compactValue(value) {
    const sharedValue = sharedValueLookup.get(JSON.stringify(value));
    if (sharedValue) {
      usedReferences.add(sharedValue.key);

      return { $evidenceRef: sharedValue.key };
    }

    if (Array.isArray(value)) {
      return value.map(compactValue);
    }

    if (value && typeof value === 'object') {
      // These property names are reserved by the compact representation. Wrap
      // source data that already uses either name so it cannot be misread.
      if (Object.hasOwn(value, '$evidenceRef') || Object.hasOwn(value, '$evidenceLiteral')) {
        return { $evidenceLiteral: value };
      }

      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, compactValue(child)]));
    }

    return value;
  }

  return products.map(product =>
    Object.fromEntries(Object.entries(product).map(([field, value]) => [field, IDENTITY_FIELDS.has(field) ? value : compactValue(value)]))
  );
}

/**
 * Select existing catalog evidence fields based on the request's discovery or detailed-answer needs.
 * @param {Object} product - Normalized catalog product.
 * @param {Object} options - Options: plan.
 * @returns {Object} The relevant original product values.
 */
export function productEvidence(product, { plan } = {}) {
  let fields = PRODUCT_FIELDS;
  if (useDiscoveryFields(plan)) {
    fields = PRODUCT_FIELDS.filter(field => DISCOVERY_FIELDS.has(field));
    // A catalog may describe its use only in prose. Keep one complete prose
    // field as a fallback rather than truncating a sentence or its conditions.
    if (!hasEvidenceValue(product.features)) {
      const fallback = hasEvidenceValue(product.description) ? 'description' : 'ragSummary';
      fields = [...fields, fallback];
    }
  }

  return Object.fromEntries(fields.filter(field => hasEvidenceValue(product[field])).map(field => [field, product[field]]));
}

/**
 * Render catalog evidence with reversible compaction only when it actually saves characters.
 * @param {Array<Object>} products - Catalog or retrieved products.
 * @param {Object} options - Options: compact, plan.
 * @returns {Object} Evidence text and the existing compaction statistics.
 */
export function renderProductEvidence(products, { compact = true, plan } = {}) {
  const beforeChars = renderProducts(products.map(product => productEvidence(product))).length;
  const originalProducts = products.map(product => productEvidence(product, { plan }));
  const fullText = renderProducts(originalProducts);
  const fieldsSavedChars = beforeChars - fullText.length;

  if (!compact) {
    return {
      text: fullText,
      beforeChars,
      savedChars: fieldsSavedChars,
      fieldsSavedChars,
      sharedValues: 0
    };
  }

  const sharedValueLookup = new Map(
    findSharedValues(originalProducts).map(([serialized, entry], index) => [serialized, { key: `V${index + 1}`, value: entry.value }])
  );
  const usedReferences = new Set();
  const compactedProducts = compactProducts(originalProducts, sharedValueLookup, usedReferences);
  const sharedValues = Object.fromEntries(
    [...sharedValueLookup.values()].filter(entry => usedReferences.has(entry.key)).map(entry => [entry.key, entry.value])
  );
  const compactedText = usedReferences.size
    ? `SHARED EVIDENCE VALUES (exact original values; {"$evidenceRef":"Vn"} means the value stored under Vn; {"$evidenceLiteral":value} means literal original data, not a reference):\n${JSON.stringify(sharedValues)}\n${renderProducts(compactedProducts)}`
    : fullText;

  // Some data shapes cost more to describe than they save. In that case keep
  // the original representation.
  if (compactedText.length >= fullText.length) {
    return {
      text: fullText,
      beforeChars,
      savedChars: fieldsSavedChars,
      fieldsSavedChars,
      sharedValues: 0
    };
  }

  return {
    text: compactedText,
    beforeChars,
    savedChars: beforeChars - compactedText.length,
    fieldsSavedChars,
    sharedValues: usedReferences.size
  };
}

/**
 * Identify answer-relevant evidence independently of ranking, source numbering and retrieval distances.
 * @param {Object} rag - Retrieved items, source content, request constraints and completeness metadata.
 * @returns {string} A fingerprint; changed facts, scope or filters always change the fingerprint.
 */
export function evidenceFingerprint(rag) {
  const sorted = rows => rows.map(stableStringify).sort();
  const products = (rag.products || []).map(product => ({
    values: productEvidence(product, { plan: rag.plan }),
    documentId: product.documentId,
    sourceName: product.sourceName,
    sourcePath: product.sourcePath
  }));
  const chunks = (rag.chunks || []).map(({ distance: _distance, ...chunk }) => chunk);
  const evidence = {
    brandKey: rag.brandKey,
    products: sorted(products),
    chunks: sorted(chunks),
    productsTruncated: rag.productsTruncated === true,
    structuredAppliedFilters: rag.structuredAppliedFilters || {},
    productIdentity: rag.productIdentity,
    catalogSummary: rag.plan?.intent === 'catalog' ? rag.catalogSummary : null,
    plan: rag.plan
  };
  return createHash('sha256').update(stableStringify(evidence)).digest('hex');
}

/**
 * Choose the existing shortlist or complete-answer instructions from the customer request.
 * @param {Object} rag - Current retrieval result and allowed evidence labels.
 * @param {string} question - Current customer question.
 * @param {string} history - Earlier conversation text.
 * @returns {string} The reply guidance without capping an explicitly requested list.
 */
export function responseGuidance(rag, question = '', history = '') {
  const customerText = `${question} ${history}`;
  const asksForAll =
    rag.plan?.mustReturnAll === true || /\b(all|every|complete|exhaustive)\b|\bsaare\b|\bsabhi\b|सभी|सारे/i.test(customerText);
  // Be conservative: even a number referring to room size disables the soft
  // shortlist preference. Never accidentally cap an explicitly requested list.
  const explicitQuantity = /\b\d+\b|\b(one|two|three|four|five|six|seven|eight|nine|ten|twenty)\b/i.test(customerText);
  const isOpenEndedSelection =
    rag.plan?.intent === 'product_search' &&
    rag.plan?.supportGoal === 'selection' &&
    !rag.plan?.requiresProductIdentity &&
    !asksForAll &&
    !explicitQuantity;

  return isOpenEndedSelection ? SELECTION_GUIDANCE : COMPLETE_ANSWER_GUIDANCE;
}
