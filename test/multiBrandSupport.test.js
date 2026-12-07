import assert from 'node:assert/strict';
import test from 'node:test';
import { getSupportContext } from '../src/config/brands/index.js';
import { buildHeuristicQueryPlan, buildPlannerMessages } from '../src/common/rag/queryPlan/index.js';
import { buildStructuredProductQuery } from '../src/models/knowledge/queries/index.js';
import { buildSupportSystemPrompt } from '../src/lib/prompt/index.js';

test('all twelve example manufacturers remain searchable within the Mr Brand tenant', () => {
  const manufacturers = Array.from({ length: 12 }, (_, index) => `Example Maker ${index + 1}`);
  for (const manufacturer of manufacturers) {
    const question = `Tell me about ${manufacturer} product features.`;
    const plan = buildHeuristicQueryPlan(question, { brand: 'mr-brand', catalogManufacturers: manufacturers });
    assert.equal(plan.filters.manufacturerBrand, manufacturer.toLowerCase());
    const query = buildStructuredProductQuery('mr-brand', plan.filters);
    assert.equal(query.parameters.find(parameter => parameter.name === '@brandKey').value, 'mr-brand');
    assert.equal(query.parameters.find(parameter => parameter.name === '@manufacturerBrand').value, manufacturer.toLowerCase());
    const messages = buildPlannerMessages(question, {
      brand: 'mr-brand', catalogManufacturers: manufacturers, businessContext: getSupportContext('mr-brand')
    });
    assert.deepEqual(JSON.parse(messages.messages[0].content).catalogManufacturers, manufacturers);
    assert.ok(messages.system.includes('more than ten product/manufacturer brands'));
    assert.ok(JSON.parse(messages.messages[0].content).currentQuestion.includes(manufacturer));
  }
});

test('missing manufacturer records retain the product question and portfolio context for web fallback', () => {
  const question = 'What are the features of Example Unlisted Maker products?';
  const plan = buildHeuristicQueryPlan(question, { brand: 'mr-brand', catalogManufacturers: [] });
  assert.ok(plan.semanticQuery.toLowerCase().includes('example unlisted maker'));
  assert.notEqual(plan.turnType, 'conversation');
  const prompt = buildSupportSystemPrompt('mr-brand');
  assert.ok(prompt.includes('use insufficient/knowledge when evidence is missing so web research can run'));
  assert.ok(!getSupportContext('comfort-zone').includes('more than ten product/manufacturer brands'));
});
