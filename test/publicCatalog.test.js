import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createPublicCatalogStore, matchesPublicProduct } from '../src/services/knowledge/publicCatalog/index.js';
import { PRODUCT_PORTFOLIO, canonicalManufacturer } from '../src/config/productPortfolio/index.js';
import { isOfficialCustomerUrl, customerLinkMessage } from '../src/common/messaging/officialLinks/index.js';
import { productEvidence } from '../src/common/rag/evidenceContext/index.js';
import { resolveProductReference } from '../src/common/rag/productIdentity/index.js';
import { shopifyListings } from '../scripts/collectPublicCatalog/normalize.js';

const catalog = JSON.parse(readFileSync(new URL('../src/data/public-catalog/products.json', import.meta.url), 'utf8'));
const emptyStore = {
  searchStructuredProducts: async () => ({ products: [], hasMore: false }),
  getCatalogSummary: async () => ({ totalProducts: 225, categories: [], manufacturers: [] })
};

test('public collection has all 17 verified brands, unique source identities and explicit evidence limits', () => {
  assert.equal(PRODUCT_PORTFOLIO.length, 17);
  assert.ok(catalog.products.length > 2000);
  assert.equal(new Set(catalog.products.map(product => product.productId)).size, catalog.products.length);
  for (const brand of PRODUCT_PORTFOLIO) assert.ok(catalog.coverage.find(row => row.key === brand.key)?.publicListings > 0, brand.name);
  for (const product of catalog.products) {
    assert.equal(new URL(product.provenance.sourceUrl).protocol, 'https:');
    assert.equal(product.warrantyMonths, undefined);
    assert.equal(product.price, undefined);
    assert.equal(product.availability, undefined);
    assert.ok(!product.manualUrls?.length && !product.safetyDataSheetUrls?.length);
    if (!product.provenance.sourceType.startsWith('retailer')) assert.ok(isOfficialCustomerUrl(product.provenance.sourceUrl, 'mr-brand'), product.provenance.sourceUrl);
  }
  assert.ok(catalog.products.filter(product => canonicalManufacturer(product.manufacturerBrand) === 'weatherbeater')
    .every(product => !product.specifications.sku && product.provenance.sourceType === 'official_product_family_page'));
});

test('variant import does not copy default size, marketing claims or warranty into other sizes', () => {
  const products = shopifyListings([{ title: 'Comfort Zone 18-Inch Industrial Floor Fan', handle: 'floor-fan', product_type: 'Fans', vendor: 'Mr. Brands, LLC.',
    body_html: '<p>18-inch, 1234 CFM, lifetime warranty</p>', options: [{ name: 'Size', values: ['18-inch', '20-inch'] }],
    variants: [{ id: 1, sku: '', option1: '18-inch' }, { id: 2, sku: 'CZ-20', option1: '20-inch' }] }],
  { brand: PRODUCT_PORTFOLIO.find(brand => brand.key === 'comfort-zone'), origin: 'https://www.comfortzoneproducts.com', fetchedAt: '2026-11-25', scope: 'portfolio_brand_catalog' });
  assert.equal(products[1].productName, 'Comfort Zone Industrial Floor Fan — 20-inch');
  assert.deepEqual(products[1].specifications, { Size: '20-inch', sku: 'CZ-20' });
  assert.equal(products[1].description, undefined);
  assert.equal(products[1].category, 'fan');
  assert.deepEqual(products[0].alternateProductIds, []);
  assert.ok(products[0].productId.includes(':1'));
});

test('new brand and exact SKU lookup work without moving records to another support tenant', async () => {
  const store = createPublicCatalogStore(emptyStore);
  const found = await store.searchStructuredProducts('mr-brand', { manufacturerBrand: 'Road and Home', productName: '692155' }, { withMetadata: true, exactReference: true });
  assert.equal(found.products.length, 1);
  assert.ok(found.products[0].productName.toLowerCase().includes('rosette'));
  assert.equal((await store.searchStructuredProducts('comfort-zone', { manufacturerBrand: 'Road & Home' }, { withMetadata: true })).products.length, 0);
  assert.equal((await store.searchStructuredProducts('unknown', {}, { withMetadata: true })).products.length, 0);
  const blackDecker = await store.searchStructuredProducts('mr-brand', { manufacturerBrand: 'Black & Decker' }, { withMetadata: true });
  assert.ok(blackDecker.products.length > 0 && blackDecker.hasMore);
});

test('existing manual, SDS, warranty and model identity survive public-source deduplication', async () => {
  const source = catalog.products.find(product => product.knownCatalogIds?.['mr-brand']);
  assert.ok(source);
  const original = { productId: source.knownCatalogIds['mr-brand'][0], manufacturerBrand: source.manufacturerBrand,
    productName: 'Verified original product', modelIds: ['ORIGINAL-MODEL'], manualPaths: ['manuals/original.pdf'],
    safetyDataSheetPaths: ['sds/original.pdf'], warrantyMonths: 12, specifications: { originalSpec: true } };
  const store = createPublicCatalogStore({ ...emptyStore, products: [source],
    searchStructuredProducts: async () => ({ products: [original], hasMore: false }) });
  const found = await store.searchStructuredProducts('mr-brand', {}, { withMetadata: true });
  assert.equal(found.products.length, 1);
  for (const field of ['productName', 'modelIds', 'manualPaths', 'safetyDataSheetPaths', 'warrantyMonths', 'specifications']) assert.deepEqual(found.products[0][field], original[field]);
  assert.equal(found.products[0].provenance.scope, 'configured_catalog');
  assert.ok(found.products[0].publicCatalogProvenance.sourceUrl);
});

test('public source constraints and provenance remain visible in compact discovery evidence', () => {
  const product = catalog.products.find(product => product.manufacturerBrand === 'BLACK+DECKER');
  assert.equal(matchesPublicProduct(product, { maxPrice: 100 }), false);
  assert.equal(matchesPublicProduct(product, { material: 'steel' }), false);
  assert.equal(matchesPublicProduct(product, { ingredient: 'x', minConcentrationPercentage: 1 }), false);
  assert.equal(matchesPublicProduct(product, { unknownConstraint: 'x' }), false);
  const evidence = productEvidence(product, { plan: { intent: 'product_search', supportGoal: 'selection', filters: {}, requestedConstraints: [] } });
  assert.equal(evidence.provenance.mrBrandsDistribution, 'not_verified_for_this_product');
  assert.equal(evidence.provenance.warrantyCoverage, 'not_established_by_catalog_listing');
});

test('a live configured SKU alias retains its manual even when it was absent from the captured export', async () => {
  const source = catalog.products.find(product => product.manufacturerBrand === 'Road & Home');
  const original = { productId: 'new-live-record', manufacturerBrand: 'Road and Home', productName: 'Existing live product',
    alternateProductIds: [source.specifications.sku], manualUrls: ['https://www.roadandhome.com/pages/manual'] };
  const store = createPublicCatalogStore({ ...emptyStore, products: [source],
    searchStructuredProducts: async () => ({ products: [original], hasMore: false }) });
  const result = await store.searchStructuredProducts('mr-brand', {}, { withMetadata: true });
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].productId, original.productId);
  assert.deepEqual(result.products[0].manualUrls, original.manualUrls);
});

test('publisher duplicate SKU stays ambiguous instead of silently merging different fans', async () => {
  const store = createPublicCatalogStore(emptyStore);
  const found = await store.searchStructuredProducts('mr-brand', { productName: 'CZ13518' }, { withMetadata: true, exactReference: true });
  assert.equal(found.products.length, 2);
  assert.ok(found.products.every(product => product.provenance.identityWarning));
  assert.equal(resolveProductReference('CZ13518', found.products).status, 'ambiguous');
});

test('catalog summary scopes public counts and existing counts instead of falsely adding them', async () => {
  const summary = await createPublicCatalogStore(emptyStore).getCatalogSummary('mr-brand');
  assert.equal(summary.totalProducts, 225);
  assert.equal(summary.publicCatalog.totalListings, catalog.products.length);
  assert.equal(summary.portfolio.length, 17);
  assert.equal(summary.manufacturers.find(row => row.manufacturerBrand === 'Scotts').productCount, 0);
  assert.ok(summary.manufacturers.find(row => row.manufacturerBrand === 'Scotts').publicListingCount > 0);
  const comfort = await createPublicCatalogStore(emptyStore).getCatalogSummary('comfort-zone');
  assert.ok(comfort.publicCatalog.manufacturers.every(row => row.manufacturerBrand === 'Comfort Zone'));
});

test('a catalog outage can use available public facts without fabricating configured counts', async () => {
  const store = createPublicCatalogStore({ ...emptyStore,
    searchStructuredProducts: async () => { throw new Error('database unavailable'); },
    getCatalogSummary: async () => { throw new Error('database unavailable'); } });
  const result = await store.searchStructuredProducts('mr-brand', { productName: '692155' }, { withMetadata: true });
  assert.equal(result.products.length, 1);
  assert.equal(result.configuredCatalogUnavailable, true);
  const summary = await store.getCatalogSummary('mr-brand');
  assert.equal(summary.totalProducts, null);
  assert.equal(summary.configuredCatalogUnavailable, true);
  await assert.rejects(store.searchStructuredProducts('mr-brand', { productName: 'not-a-real-product-xyz' }, { withMetadata: true }), /database unavailable/);
});

test('verified official brand URLs create buttons; retailer and lookalike URLs stay blocked', () => {
  for (const url of ['https://www.roadandhome.com/products/rvp181', 'https://www.blackanddecker.com/products/x',
    'https://vpracingfuels.com/products/x', 'https://scottsmiraclegro.com/en-us/brands/scotts/']) {
    assert.equal(customerLinkMessage(`Product details. [Official product](${url})`, 'mr-brand').links[0]?.uri, url);
    assert.equal(isOfficialCustomerUrl(url, 'comfort-zone'), false);
  }
  for (const url of ['https://www.pacoa.com/products.html', 'https://weatherbeater.com/', 'https://blackanddecker.com.evil.test/x']) assert.equal(isOfficialCustomerUrl(url, 'mr-brand'), false);
});
