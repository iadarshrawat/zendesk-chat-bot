import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT_PORTFOLIO, PORTFOLIO_SOURCE_URL, canonicalManufacturer } from '../../src/config/productPortfolio/index.js';
import { cleanText, deduplicateListings, listing, schemaListings, shellListing, shopifyListings } from './normalize.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const rawDir = process.argv[2];
if (!rawDir) throw new Error('Usage: node scripts/collectPublicCatalog/index.js <downloaded-source-directory> [configured-catalog-export.json]');
const configuredPath = process.argv[3];
const checkedAt = '2026-11-25';
const readJson = async name => JSON.parse(await readFile(path.join(rawDir, name), 'utf8'));
const readText = name => readFile(path.join(rawDir, name), 'utf8');
const files = await readdir(rawDir);
const getBrand = key => PRODUCT_PORTFOLIO.find(brand => brand.key === key);
const collected = [];
const sources = [];
const issues = [];
for (const [key, origin, scope] of [
  ['comfort-zone', 'https://www.comfortzoneproducts.com', 'portfolio_brand_catalog'],
  ['road-home', 'https://www.roadandhome.com', 'portfolio_brand_catalog'],
  ['black-decker', 'https://www.blackanddecker.com', 'manufacturer_range'],
  ['vp-racing', 'https://vpracingfuels.com', 'manufacturer_range']
]) {
  let complete = false;
  let parents = 0;
  for (let page = 1; page <= 50; page++) {
    const name = `${key}-products-page-${page}.json`;
    if (!files.includes(name)) break;
    const { products } = await readJson(name);
    if (!Array.isArray(products)) throw new Error(`Invalid product feed: ${name}`);
    parents += products.length;
    collected.push(...shopifyListings(products, { brand: getBrand(key), origin, fetchedAt: checkedAt, scope }));
    sources.push({ brand: key, url: `${origin}/products.json?limit=250&page=${page}`, parentListings: products.length });
    if (products.length === 0) { complete = true; break; }
  }
  if (!complete) issues.push(`${key}: last empty public product feed page was not captured`);
  console.log(`${key}: ${parents} parent listings; feed pagination ${complete ? 'complete' : 'partial'}`);
}

const shellManifest = await readJson('shell-fetch-manifest.json');
for (const source of shellManifest) {
  const key = source.name.startsWith('pennzoil-') ? 'pennzoil' : source.name.startsWith('quaker-state-') ? 'quaker-state' : null;
  if (!key || source.error) continue;
  const item = shellListing(await readJson(`${source.name}.json`), { brand: getBrand(key), fetchedAt: checkedAt });
  if (item) { collected.push(item); sources.push({ brand: key, url: item.provenance.sourceUrl, listingType: 'product_family' }); }
}

const smgManifest = [...await readJson('smg-fetch-manifest.json'), ...(files.includes('smg-extra-fetch-manifest.json') ? await readJson('smg-extra-fetch-manifest.json') : [])];
const smgKeys = new Set();
for (const source of smgManifest) {
  const key = source.url.includes('/brands/miracle-gro/') ? 'miracle-gro' : 'scotts';
  if (source.error) { issues.push(`${source.url}: ${source.error}`); continue; }
  const html = await readFile(path.join(rawDir, 'smg-pages', source.file), 'utf8');
  const records = schemaListings(html, { brand: getBrand(key), sourceUrl: source.finalUrl || source.url, fetchedAt: checkedAt });
  for (const record of records) {
    const sourceKey = `${key}:${record.specifications.sku || record.productName}`;
    if (smgKeys.has(sourceKey)) continue;
    smgKeys.add(sourceKey);
    record.category = source.url.split('/products/')[1]?.split('/')[0]?.replaceAll('-', ' ') || record.category;
    collected.push(record);
  }
  sources.push({ brand: key, url: source.url, listingType: 'product_page' });
}
for (const source of await readJson('smg-listing-identities.json')) {
  const sourceKey = `${source.brand}:${source.url.split('/').at(-1).replace(/\.html$/, '')}`;
  // The catalog contains a few duplicate URLs and products absent from its sitemap.
  if (smgKeys.has(sourceKey)) continue;
  smgKeys.add(sourceKey);
  collected.push(listing({ brand: getBrand(source.brand), name: source.name, sourceUrl: source.url,
    sourceType: 'official_catalog_identity', fetchedAt: checkedAt }));
}

// Manually reviewed public catalog/retailer identities. No retailer marketing
// prose, prices, warranty terms or operational instructions enter this file.
for (const source of await readJson('reviewed-identities.json')) {
  collected.push(listing({ ...source, brand: getBrand(source.brand), fetchedAt: checkedAt }));
  sources.push({ brand: source.brand, url: source.sourceUrl, listingType: source.sourceType });
}

const products = deduplicateListings(collected);
const publisherSkus = new Map();
for (const product of products) {
  if (!product.specifications.sku) continue;
  const key = `${canonicalManufacturer(product.manufacturerBrand)}:${product.specifications.sku.toLowerCase()}`;
  const rows = publisherSkus.get(key) || [];
  rows.push(product);
  publisherSkus.set(key, rows);
}
for (const [sku, rows] of publisherSkus) {
  if (rows.length < 2) continue;
  issues.push(`${sku}: publisher reuses the SKU across ${rows.length} different listings; product identity is ambiguous`);
  for (const row of rows) row.provenance.identityWarning = 'Publisher SKU appears on multiple different products; verify product name/photo before model-specific advice.';
}
let configured = null;
if (configuredPath) {
  configured = JSON.parse(await readFile(configuredPath, 'utf8'));
  const norm = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const skuCounts = new Map();
  for (const product of products) {
    const sku = product.specifications.sku;
    if (sku) { const key = `${canonicalManufacturer(product.manufacturerBrand)}:${norm(sku)}`; skuCounts.set(key, (skuCounts.get(key) || 0) + 1); }
  }
  for (const product of products) {
    const sku = product.specifications.sku;
    const maker = canonicalManufacturer(product.manufacturerBrand);
    if (!sku || skuCounts.get(`${maker}:${norm(sku)}`) !== 1) continue;
    const known = {};
    for (const partition of configured.brands) {
      const matches = partition.products.filter(old => canonicalManufacturer(old.manufacturer) === maker &&
        [old.id, ...(old.models || []), old.model].some(id => id && norm(id) === norm(sku)));
      if (matches.length === 1) known[partition.brand] = [matches[0].id];
    }
    if (Object.keys(known).length) product.knownCatalogIds = known;
  }
}
const coverage = PRODUCT_PORTFOLIO.map(brand => {
  const rows = products.filter(product => canonicalManufacturer(product.manufacturerBrand) === brand.key);
  return { ...brand, publicListings: rows.length, officialListings: rows.filter(row => !row.provenance.sourceType.startsWith('retailer')).length,
    retailerOnlyListings: rows.filter(row => row.provenance.sourceType.startsWith('retailer')).length,
    status: rows.length ? 'public_listings_collected' : 'brand_verified_no_public_sku_catalog_found' };
});
const result = { schemaVersion: 1, checkedAt, portfolioSourceUrl: PORTFOLIO_SOURCE_URL, coverage,
  limitations: [
    'Mr Brands full Products catalog requires credentials that are unavailable. Public internet collection is not guaranteed exhaustive.',
    'US storefront scope. Shopify variants count separately; other entries may be product families with no published SKU.',
    'A licensed manufacturer range does not prove Mr Brands distribution or warranty/service responsibility for each product.',
    'Retailer-only identities are provisional; do not use them as technical, stock, price or warranty evidence. Customer links remain official-only.',
    'Public product/catalog pages are not manuals or SDS. Missing technical documents need further official-source research.',
    'Weatherbeater paint/stain SKUs were not publicly verified. weatherbeater.com describes a different window/siding business and is excluded.'
  ], collectionIssues: issues, sources: [...new Map(sources.map(source => [source.url, source])).values()], products };
const destination = path.join(root, 'src/data/public-catalog');
await mkdir(destination, { recursive: true });
await writeFile(path.join(destination, 'products.json'), `${JSON.stringify(result, null, 2)}\n`);
if (configured) {
  // Keep the previously verified active Cosmos counts intact. The supplement is
  // local until application deployment and must not be represented as published.
  configured.publicCatalog = { ...result, deploymentStatus: 'local_supplement_not_published_to_cosmos' };
  await writeFile(configuredPath, `${JSON.stringify(configured, null, 2)}\n`);
  const csv = [ ['Manufacturer', 'Product', 'SKU', 'Models', 'Category', 'Scope', 'Source type', 'Source URL'],
    ...products.map(product => [product.manufacturerBrand, product.productName, product.specifications.sku || '', product.modelIds.join(' | '), product.category, product.provenance.scope, product.provenance.sourceType, product.provenance.sourceUrl]) ]
    .map(row => row.map(value => { const cell = String(value); return `"${(/^[\s]*[=+@-]/.test(cell) ? `'${cell}` : cell).replaceAll('"', '""')}"`; }).join(',')).join('\n');
  await writeFile(path.join(path.dirname(configuredPath), 'public-products.csv'), `\uFEFF${csv}\n`);
}
console.log(JSON.stringify({ totalPublicListings: products.length, brands: coverage.map(({ name, publicListings, retailerOnlyListings }) => ({ name, publicListings, retailerOnlyListings })), issues: issues.length }, null, 2));
