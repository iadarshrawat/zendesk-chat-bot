import { createHash } from 'node:crypto';

export const cleanText = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 16);

export function listing({ brand, name, sourceUrl, sourceType = 'official_product_page', sourceId, sku, category, specifications = {}, imageUrl, fetchedAt, sourceCatalogUrl, scope = 'manufacturer_range', modelIds = [] }) {
  if (!brand || !cleanText(name) || new URL(sourceUrl).protocol !== 'https:') throw new Error('A public listing needs a brand, name and HTTPS source');
  const id = `public:${brand.key}:${sourceId || digest(sourceUrl + String(sku || cleanText(name)))}`;
  return {
    productId: id, documentId: `catalog:${id}`, alternateProductIds: sku ? [String(sku).trim()] : [], modelIds,
    productName: cleanText(name), manufacturerBrand: brand.name,
    category: ({ fans: 'fan', heaters: 'heater' })[cleanText(category).toLowerCase()] || cleanText(category).toLowerCase() || 'unspecified',
    specifications: { ...specifications, ...(sku ? { sku: String(sku).trim() } : {}) },
    documentationUrl: sourceUrl,
    // These are product listings, not verified operating manuals or SDS files.
    documentLinks: [{ url: sourceUrl, documentType: sourceType.includes('catalog') ? 'catalog' : 'product_page',
      label: sourceType.startsWith('retailer') ? 'Retailer listing' : sourceType.includes('catalog') ? 'Official catalog' : 'Official product information' }],
    sourceName: new URL(sourceUrl).hostname, sourcePath: sourceUrl,
    provenance: { sourceUrl, sourceCatalogUrl: sourceCatalogUrl || sourceUrl, sourceType, fetchedAt, scope,
      mrBrandsDistribution: scope === 'portfolio_brand_catalog' ? 'brand_catalog' : 'not_verified_for_this_product',
      warrantyCoverage: 'not_established_by_catalog_listing', market: 'US', ...(imageUrl ? { imageUrl } : {}) }
  };
}

/** Each variant retains only its explicit options. Parent prose is deliberately
 * excluded: default-variant dimensions and claims often conflict with siblings. */
export function shopifyListings(products, { brand, origin, fetchedAt, scope }) {
  const result = [];
  for (const product of products) {
    // The publisher also lists a different protein-powder label. It is not one
    // of the requested portfolio brands, so exclude it from VP Racing matches.
    if (brand.key === 'vp-racing' && /whey.*protein|protein powder/i.test(product.title)) continue;
    const variants = product.variants || [];
    const variableSize = (product.options || []).some(option => /size|length|width|diameter|capacity/i.test(option.name) && option.values?.length > 1);
    const family = variableSize ? product.title.replace(/\b\d+(?:\.\d+)?\s*[- ]?(?:(?:inches|inch|foot|feet|ft|ounces|ounce|oz|gallons|gallon|quarts|quart|liters|liter)\b|["”])/ig, '').replace(/\s+/g, ' ').trim() : product.title;
    for (const variant of variants) {
      const options = Object.fromEntries((product.options || []).map((option, i) => [option.name, variant[`option${i + 1}`]]).filter(([key, value]) => value && key !== 'Title' && value !== 'Default Title'));
      const suffix = Object.values(options).join(' / ');
      const row = listing({ brand, name: `${family}${suffix ? ` — ${suffix}` : ''}`,
        sourceUrl: `${origin}/products/${product.handle}?variant=${variant.id}`,
        sourceCatalogUrl: `${origin}/products.json`, sourceId: String(variant.id), sku: variant.sku,
        category: product.product_type, specifications: options,
        imageUrl: product.images?.find(image => image.variant_ids?.includes(variant.id))?.src || (variants.length === 1 ? product.images?.[0]?.src : undefined),
        fetchedAt, scope });
      row.provenance.sourceVendor = product.vendor;
      row.provenance.parentProductName = product.title;
      result.push(row);
    }
  }
  return result;
}

export function shellListing(model, { brand, fetchedAt }) {
  const nodes = [];
  function walk(value) {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') { if (value.organism) nodes.push(value); Object.values(value).forEach(walk); }
  }
  walk(model);
  const metadata = nodes.find(node => node.organism === 'Metadata')?.model;
  const sourceUrl = metadata?.links?.find(link => link.value?.includes('/products/'))?.value;
  if (!sourceUrl || !metadata.title) return null;
  // A navigation leaf can still describe a family (e.g. oil filters). Do not invent SKUs or viscosity/pack variants.
  return listing({ brand, name: metadata.title, sourceUrl, category: 'lubricants and filters',
    imageUrl: metadata.image?.src, fetchedAt, sourceType: 'official_product_family_page' });
}

export function schemaListings(html, { brand, sourceUrl, fetchedAt }) {
  const products = [];
  function visit(value) {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
    if (types.includes('Product')) products.push(value);
    else Object.values(value).forEach(visit);
  }
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1])); } catch { /* Malformed metadata is not product evidence. */ }
  }
  return products.filter(product => product.name).map(product => listing({ brand, name: product.name, sourceUrl,
    sku: product.sku, modelIds: product.mpn ? [String(product.mpn)] : [], category: product.category,
    imageUrl: Array.isArray(product.image) ? product.image[0] : product.image?.url || product.image,
    fetchedAt }));
}

export function deduplicateListings(products) {
  const bySourceId = new Map();
  for (const product of products) {
    const existing = bySourceId.get(product.productId);
    if (existing && existing.productName !== product.productName) throw new Error(`Conflicting public identity: ${product.productId}`);
    bySourceId.set(product.productId, product);
  }
  return [...bySourceId.values()].sort((a, b) => a.manufacturerBrand.localeCompare(b.manufacturerBrand) || a.productName.localeCompare(b.productName) || a.productId.localeCompare(b.productId));
}
