import { readFileSync } from 'node:fs';
import { PRODUCT_PORTFOLIO, PORTFOLIO_SOURCE_URL, canonicalManufacturer } from '../../../config/productPortfolio/index.js';
import { isResponseTimeout } from '../../../common/utils/responseBudget/index.js';

const catalog = JSON.parse(readFileSync(new URL('../../../data/public-catalog/products.json', import.meta.url), 'utf8'));
const text = value => String(value ?? '').trim().toLowerCase();
const compact = value => text(value).replace(/[^a-z0-9]/g, '');
const identifiers = product => [product.productId, ...(product.alternateProductIds || []), ...(product.modelIds || []), product.specifications?.model].filter(Boolean);

function permitted(brandKey, product) {
  return brandKey === 'mr-brand' || (brandKey === 'comfort-zone' && canonicalManufacturer(product.manufacturerBrand) === 'comfort-zone');
}

/** Unknown or unavailable constraints must not be silently ignored. */
export function matchesPublicProduct(product, filters = {}, { exactReference = false } = {}) {
  return Object.entries(filters).every(([field, value]) => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return true;
    switch (field) {
      case 'productName': return identifiers(product).some(id => compact(id) === compact(value)) ||
        (exactReference ? text(product.productName) === text(value) : text(product.productName).includes(text(value)));
      case 'productIds': return value.some(id => identifiers(product).some(candidate => compact(candidate) === compact(id)));
      case 'manufacturerBrand': return canonicalManufacturer(product.manufacturerBrand) === canonicalManufacturer(value);
      case 'category': return text(product.category) === text(value);
      case 'productUse': return [product.productUse, ...(product.useCases || [])].some(use => text(use) === text(value));
      case 'color': return (product.colors || []).some(color => text(color) === text(value));
      case 'material': return (product.materials || []).some(material => text(material) === text(value));
      case 'maxPrice': return Number.isFinite(product.price) && product.price <= Number(value);
      case 'ingredient': return (product.ingredients || []).some(ingredient => text(ingredient.name) === text(value) &&
        (filters.minConcentrationPercentage == null || ingredient.concentrationPercentage >= Number(filters.minConcentrationPercentage)));
      case 'minConcentrationPercentage': return Boolean(filters.ingredient);
      default: return false;
    }
  });
}

function forPartition(product, brandKey) {
  const knownIds = product.knownCatalogIds?.[brandKey] || [];
  return { ...product, productId: knownIds.length === 1 ? knownIds[0] : product.productId,
    alternateProductIds: [...new Set([...product.alternateProductIds, ...knownIds])], brandKey };
}

export function mergeCatalogProducts(stored, publicProducts) {
  const merged = [...stored];
  const keyFor = (product, id) => `${canonicalManufacturer(product.manufacturerBrand)}:${compact(id)}`;
  const positions = new Map(merged.map((product, index) => [keyFor(product, product.productId), index]));
  const originalAliases = new Map();
  stored.forEach((product, index) => {
    for (const id of identifiers(product)) {
      const key = keyFor(product, id);
      const matches = originalAliases.get(key) || new Set();
      matches.add(index);
      originalAliases.set(key, matches);
    }
  });
  for (const product of publicProducts) {
    let index = [product.productId, ...(product.knownCatalogIds?.[product.brandKey] || [])]
      .map(id => positions.get(keyFor(product, id))).find(position => position != null);
    // Newly published configured records may not be in the captured identity
    // index. A unique live alias is still enough to retain their documents.
    if (index == null && product.specifications?.sku && !product.provenance?.identityWarning) {
      const aliases = originalAliases.get(keyFor(product, product.specifications.sku));
      if (aliases?.size === 1) index = [...aliases][0];
    }
    const duplicate = index != null ? merged[index] : null;
    if (duplicate) {
      // Original models, manuals, SDS references, policies and specifications win.
      const links = [...(duplicate.documentLinks || []), ...(product.documentLinks || [])];
      const urls = new Set();
      const combined = { ...product, ...duplicate, publicCatalogProvenance: product.provenance,
        provenance: duplicate.provenance || { scope: 'configured_catalog', sourceType: 'configured_catalog' },
        documentationUrl: duplicate.documentationUrl || product.documentationUrl,
        documentLinks: links.filter(link => !urls.has(link.url) && urls.add(link.url)) };
      merged[index] = combined;
    } else {
      positions.set(keyFor(product, product.productId), merged.length);
      merged.push(product);
    }
  }
  return merged;
}

/** Public records supplement the configured snapshot without replacing its docs
 * or publishing a partial ingestion. No network request runs at chat time. */
export function createPublicCatalogStore({ searchStructuredProducts, getCatalogSummary, limit = 20, products = catalog.products }) {
  return {
    async searchStructuredProducts(brandKey, filters = {}, options = {}) {
      const local = products.filter(product => permitted(brandKey, product)).map(product => forPartition(product, brandKey))
        .filter(product => matchesPublicProduct(product, filters, options));
      let stored;
      try { stored = await searchStructuredProducts(brandKey, filters, { ...options, withMetadata: true }); }
      catch (error) {
        if (isResponseTimeout(error) || !local.length) throw error;
        console.warn('Configured catalog unavailable; using verified public listings.');
        stored = { products: [], hasMore: false, unavailable: true };
      }
      const merged = mergeCatalogProducts(stored.products, local);
      const result = { products: merged.slice(0, limit), hasMore: Boolean(stored.hasMore || merged.length > limit), limit,
        ...(stored.unavailable ? { configuredCatalogUnavailable: true } : {}) };
      return options.withMetadata ? result : result.products;
    },
    async getCatalogSummary(brandKey) {
      const local = products.filter(product => permitted(brandKey, product));
      // Unknown support tenants cannot inherit the Mr Brands portfolio.
      if (!['mr-brand', 'comfort-zone'].includes(brandKey)) return getCatalogSummary(brandKey);
      let stored;
      try { stored = await getCatalogSummary(brandKey); }
      catch (error) {
        if (isResponseTimeout(error)) throw error;
        console.warn('Configured catalog summary unavailable; public coverage is partial.');
        stored = { totalProducts: null, categories: [], manufacturers: [], configuredCatalogUnavailable: true };
      }
      const relevantBrands = PRODUCT_PORTFOLIO.filter(brand => brandKey === 'mr-brand' || brand.key === 'comfort-zone');
      const manufacturers = relevantBrands.map(brand => ({ manufacturerBrand: brand.name,
        productCount: local.filter(product => canonicalManufacturer(product.manufacturerBrand) === brand.key).length }));
      const categories = [...new Set(local.map(product => product.category))].map(category => ({ category,
        productCount: local.filter(product => product.category === category).length }));
      return { ...stored,
        // Planner vocabulary includes both sources; counts stay explicitly scoped.
        manufacturers: [...stored.manufacturers.map(row => ({ ...row,
          publicListingCount: manufacturers.find(item => canonicalManufacturer(item.manufacturerBrand) === canonicalManufacturer(row.manufacturerBrand))?.productCount || 0 })),
        ...manufacturers.filter(row => !stored.manufacturers.some(old => canonicalManufacturer(old.manufacturerBrand) === canonicalManufacturer(row.manufacturerBrand)))
          .map(row => ({ manufacturerBrand: row.manufacturerBrand, productCount: 0, publicListingCount: row.productCount }))],
        categories: [...stored.categories.map(row => ({ ...row, publicListingCount: categories.find(item => item.category === row.category)?.productCount || 0 })),
        ...categories.filter(row => !stored.categories.some(old => old.category === row.category))
          .map(row => ({ category: row.category, productCount: 0, publicListingCount: row.productCount }))],
        publicCatalog: { checkedAt: catalog.checkedAt, totalListings: local.length, manufacturers, categories,
          coverage: 'Public US storefront listings and product families; not an exhaustive world-wide catalog. Variants count separately. Counts overlap the configured catalog.',
          limitations: brandKey === 'comfort-zone' ? [
            'Comfort Zone public US storefront scope only; counts overlap the configured Comfort Zone catalog.',
            'Variant options establish only their explicit facts. Product pages do not establish warranty coverage, stock, prices, manuals or SDS.',
            'The publisher reuses SKU CZ13518 on different fans; verify the product identity before model-specific advice.'
          ] : catalog.limitations },
        portfolio: relevantBrands.map(({ name, relationship, families }) => ({ name, relationship, families })),
        portfolioSourceUrl: brandKey === 'comfort-zone' ? 'https://www.comfortzoneproducts.com/' : PORTFOLIO_SOURCE_URL };
    }
  };
}
