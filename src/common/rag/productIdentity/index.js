function normalizeIdentity(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function compactIdentity(value) {
  return normalizeIdentity(value).replace(/ /g, '');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Retail labels append region and colour codes to the catalog model, often
// without a separator: CZ40EBK-EC, CZ260EREC, CZ798BKCN, CZ2062c.
const REGION_SUFFIX = /(?:ec|cn|ca|us|uk)$/;
const VARIANT_SUFFIX = /(?:bk|wt|wh|gr|gy|sl|bl|bn|rd|w|b|c)$/;
const MODEL_STEM = /^(?=.*[a-z])(?=.*\d)[a-z0-9]{4,}$/;

/**
 * List lookup keys for a model reference: the literal value first, then shorter
 * stems with retail region/colour suffixes removed. Stems are only used after an
 * exact match fails, so a real model containing these letters still wins.
 * @param {string} reference - Customer-supplied model, SKU or item number.
 * @returns {Array<string>} Unique lowercase keys, most specific first.
 */
export function modelReferenceVariants(reference) {
  const literal = String(reference || '').normalize('NFKC').trim().toLowerCase();
  const compact = compactIdentity(literal);
  const variants = [literal, compact];
  if (!MODEL_STEM.test(compact)) return [...new Set(variants.filter(Boolean))];
  let stem = compact;
  if (REGION_SUFFIX.test(stem) && MODEL_STEM.test(stem.replace(REGION_SUFFIX, ''))) {
    stem = stem.replace(REGION_SUFFIX, '');
    variants.push(stem);
  }
  for (let removed = 0; removed < 2 && VARIANT_SUFFIX.test(stem); removed += 1) {
    const shorter = stem.replace(VARIANT_SUFFIX, '');
    // Stop before a suffix strip would remove the model's own digits.
    if (!MODEL_STEM.test(shorter) || !/\d[a-z]{0,3}$/.test(shorter)) break;
    stem = shorter;
    variants.push(stem);
  }
  return [...new Set(variants.filter(Boolean))];
}

function variantKeys(value) {
  return modelReferenceVariants(value).map(compactIdentity);
}

function modelIdentifiers(product) {
  // Existing published catalogs can have empty modelIds while still retaining
  // an explicit model in specifications. Resolve those records without a rewrite.
  return [...(product.modelIds || []), product.specifications?.model, product.specifications?.modelSeries]
    .filter(value => typeof value === 'string' && value.trim());
}

function productIdentityValues(product) {
  return [product.productId, ...(product.alternateProductIds || []), ...modelIdentifiers(product), product.productName];
}

/**
 * Match a product identifier using the existing boundary rules.
 * @param {Object} product - Normalized catalog product.
 * @param {string} normalizedReference - Normalized customer product reference.
 * @returns {boolean} Whether the identifier appears as a valid product reference.
 */
function hasIdentifierInText(product, normalizedReference) {
  return [product.productId, ...(product.alternateProductIds || []), ...modelIdentifiers(product)].some(identifier => {
    const normalizedIdentifier = normalizeIdentity(identifier);
    if (!normalizedIdentifier) {
      return false;
    }

    const pattern = new RegExp(`(^| )${escapeRegExp(normalizedIdentifier)}( |$)`, 'u');

    return pattern.test(normalizedReference);
  });
}

/**
 * Classify product matches while accounting for incomplete catalog results.
 * @param {Array<Object>} products - Matching catalog products.
 * @param {Object} options - Result truncation, customer reference, and embedded-ID flag.
 * @returns {Object} The resolved, unresolved, or ambiguous status with its products.
 */
function identityResult(products, { truncated, reference, embedded = false }) {
  if (products.length > 1) {
    return { status: 'ambiguous', products };
  }

  const productId = normalizeIdentity(products[0].productId);
  const referenceMatchesId = embedded
    ? new RegExp(`(^| )${escapeRegExp(productId)}( |$)`, 'u').test(normalizeIdentity(reference))
    : productId === normalizeIdentity(reference);
  const status = truncated && !referenceMatchesId ? 'unresolved' : 'resolved';

  return { status, products };
}

/**
 * Resolve the customer's product reference using the existing alias and ambiguity checks.
 * @param {string} reference - Customer product name, model, or alias.
 * @param {Array<Object>} products - Catalog or retrieved products.
 * @param {Object} options - Options: truncated.
 * @returns {Object} The existing resolved, ambiguous, or missing product-reference result.
 */
export function resolveProductReference(reference, products = [], { truncated = false } = {}) {
  if (!reference) {
    return { status: 'none', products: [] };
  }

  const referenceKey = compactIdentity(reference);
  const distinctProducts = [
    ...new Map(products.filter(product => product.productId).map(product => [normalizeIdentity(product.productId), product])).values()
  ];

  const exactMatches = distinctProducts.filter(product =>
    productIdentityValues(product).some(value => compactIdentity(value) === referenceKey)
  );
  if (exactMatches.length) {
    // An exact canonical SKU can resolve a product in a partial catalog. A name
    // may have unseen duplicates, so it must not establish uniqueness there.
    return identityResult(exactMatches, { truncated, reference });
  }

  const normalizedReference = normalizeIdentity(reference);
  const embeddedMatches = distinctProducts.filter(product => hasIdentifierInText(product, normalizedReference));
  if (embeddedMatches.length) {
    return identityResult(embeddedMatches, {
      truncated,
      reference,
      embedded: true
    });
  }

  // A retail label variant (CZ40EBK-EC) and its catalog model (CZ40E) share a
  // stem. Compare stems of both sides so either may carry the extra suffix.
  // The most specific stem wins, so CZ40EBK-EC prefers CZ40EBK over CZ40E/CZ40EW.
  const referenceStems = [...new Set(variantKeys(reference).slice(1))].filter(key => key !== referenceKey);
  const identifierValues = product => [product.productId, ...(product.alternateProductIds || []), ...modelIdentifiers(product)];
  for (const compareProductStems of [false, true]) {
    for (const key of referenceStems) {
      const variantMatches = distinctProducts.filter(product =>
        identifierValues(product).some(value =>
          compareProductStems ? variantKeys(value).includes(key) : compactIdentity(value) === key
        )
      );
      if (variantMatches.length) {
        return identityResult(variantMatches, { truncated, reference: variantMatches[0].productId });
      }
    }
  }
  // A customer may type the bare stem (CZ260ER) for a catalog colour variant (CZ260ERBK).
  const productStemMatches = distinctProducts.filter(product =>
    identifierValues(product).some(value => variantKeys(value).slice(1).includes(referenceKey))
  );
  if (productStemMatches.length && MODEL_STEM.test(referenceKey)) {
    return identityResult(productStemMatches, { truncated, reference: productStemMatches[0].productId });
  }

  const referenceTerms = new Set(normalizedReference.split(' ').filter(Boolean));
  if (referenceTerms.size < 3) {
    return { status: 'unresolved', products: [] };
  }

  const rankedProducts = distinctProducts
    .map(product => {
      const nameTerms = new Set(normalizeIdentity(product.productName).split(' ').filter(Boolean));
      const overlap = [...referenceTerms].filter(term => nameTerms.has(term)).length;
      const score = (2 * overlap) / (referenceTerms.size + nameTerms.size);

      return { product, overlap, score };
    })
    .filter(({ overlap, score }) => overlap >= 3 && score >= 0.72)
    .sort((left, right) => right.score - left.score);

  if (!rankedProducts.length) {
    return { status: 'unresolved', products: [] };
  }

  const bestMatches = rankedProducts.slice(0, 4).map(({ product }) => product);
  if (truncated) {
    return { status: 'unresolved', products: bestMatches };
  }

  const topScoresAreClose = rankedProducts[1] && rankedProducts[0].score - rankedProducts[1].score < 0.12;
  if (topScoresAreClose) {
    return { status: 'ambiguous', products: bestMatches };
  }

  return { status: 'resolved', products: [rankedProducts[0].product] };
}

/**
 * Collect a product's canonical ID and existing alternate and model identifiers.
 * @param {Object} identity - Resolved or ambiguous product reference.
 * @returns {Array<string>} Unique product identity values.
 */
export function productIdentifiers(identity) {
  return identity?.status === 'resolved'
    ? [
        ...new Set(
          identity.products
            .flatMap(product => [product.productId, ...(product.alternateProductIds || [])])
            .filter(Boolean)
            .map(value => String(value).toLowerCase())
        )
      ]
    : [];
}

/**
 * Reject chunk evidence explicitly scoped to a different resolved product.
 * @param {Object} chunk - Knowledge chunk with product identity metadata.
 * @param {Object} identity - Resolved or ambiguous product reference.
 * @returns {boolean} Whether the chunk conflicts with the selected product.
 */
export function isConflictingProductChunk(chunk, identity) {
  const ids = productIdentifiers(identity);
  if (!ids.length || chunk.documentScope === 'brand') {
    return false;
  }
  const scoped = chunk.documentScope === 'product';
  const chunkIds = [
    ...new Set(
      [...(chunk.productIds || []), chunk.productId, ...(chunk.alternateProductIds || [])]
        .filter(Boolean)
        .map(value => String(value).toLowerCase())
    )
  ];
  if (!scoped || !chunkIds.length) {
    return false;
  }

  return !chunkIds.some(id => ids.includes(id));
}
