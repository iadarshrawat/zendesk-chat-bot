import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { ingestKnowledgePath } from '../src/services/knowledge/ingestion/index.js';
import { loadProductCatalogFile, parseKnowledgeDocument } from '../src/services/knowledge/documents/index.js';
import { chunkDocument } from '../src/services/knowledge/chunks/index.js';

async function preparedPackage(t, { linked = true, manual = true, missingProfile = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'zendesk-data-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'catalog-profiles'));
  await mkdir(path.join(root, 'manuals'));
  const product = {
    productId: '123774',
    productName: 'Comfort Zone 6-inch Clip Fan',
    specifications: { modelSeries: 'CZ6C' },
    manualPaths: manual ? ['manuals/123774.json'] : [],
    catalogProfilePaths: linked ? ['catalog-profiles/123774.json'] : [],
    documentationUrl: 'https://support.example.com/articles/123774',
    manualUrls: ['https://support.example.com/attachments/123774']
  };
  const profile = {
    schemaVersion: 'rag-prepared-1.0',
    documentType: 'product_catalog',
    documentScope: 'product',
    product,
    source: { suppliedPath: 'products.json', suppliedFileSha256: 'source-hash' },
    review: { status: 'review_required' },
    sections: [{
      sectionTitle: 'Catalog information',
      content: 'A supplied catalog profile with a public manual download reference.',
      sourcePath: 'products.json',
      pageStart: 2,
      pageEnd: 2,
      originalPageStart: 3,
      originalPageEnd: 3,
      pageReferenceKind: 'catalog_field',
      qualityStatus: 'review_required',
      qualityFlags: ['verify_source']
    }]
  };
  await writeFile(path.join(root, 'products.json'), JSON.stringify({ products: [product] }));
  if (!missingProfile) await writeFile(path.join(root, 'catalog-profiles/123774.json'), JSON.stringify(profile));
  if (manual) {
    await writeFile(path.join(root, 'manuals/123774.json'), JSON.stringify({
      product,
      sections: [{ sectionTitle: 'Operation', content: 'Use the documented controls described in the supplied manual.' }]
    }));
  }
  return root;
}

test('prepared data packages ingest catalog profiles separately from manuals without external services', async t => {
  const root = await preparedPackage(t);
  const result = await ingestKnowledgePath(root, { brandKey: 'mr-brand', validateOnly: true });
  assert.equal(result.summary.products, 1);
  assert.equal(result.summary.manuals, 1);
  assert.equal(result.summary.catalogProfiles, 1);
  assert.equal(result.summary.documents, 2);
  assert.equal(result.summary.published, false);
  assert.equal(result.results.find(row => row.documentType === 'product_catalog').catalogMatchMethod, 'catalog_profile_path');

  const { products } = await loadProductCatalogFile(path.join(root, 'products.json'));
  const document = await parseKnowledgeDocument(path.join(root, 'catalog-profiles/123774.json'), {
    relativePath: 'catalog-profiles/123774.json', productMetadata: products[0]
  });
  assert.equal(document.documentType, 'product_catalog');
  assert.equal(document.sourceMetadata.suppliedFileSha256, 'source-hash');
  assert.equal(document.sourceReview.status, 'review_required');
  const [chunk] = chunkDocument(document);
  assert.equal(chunk.originalSourcePath, 'products.json');
  assert.equal(chunk.pageStart, 2);
  assert.equal(chunk.originalPageStart, 3);
  assert.deepEqual(chunk.qualityFlags, ['verify_source']);
  assert.ok(chunk.content.includes('Source quality: review_required'));
});

test('a matching profile filename cannot replace an explicit catalogProfilePaths link', async t => {
  const root = await preparedPackage(t, { linked: false });
  await assert.rejects(ingestKnowledgePath(root, { brandKey: 'mr-brand', validateOnly: true }), /exact catalogProfilePaths/);
});

test('a configured catalog profile must exist in the complete package', async t => {
  const root = await preparedPackage(t, { missingProfile: true });
  await assert.rejects(ingestKnowledgePath(root, { brandKey: 'mr-brand', validateOnly: true }), /catalogProfilePath does not exist/);
});

test('catalog profiles do not satisfy the instruction-manual requirement', async t => {
  const root = await preparedPackage(t, { manual: false });
  await assert.rejects(ingestKnowledgePath(root, { brandKey: 'mr-brand', validateOnly: true }), /Products without a matching manual: 123774/);
});
