import assert from 'node:assert/strict';
import test from 'node:test';
import { isOfficialCustomerUrl, customerLinkMessage } from '../src/common/messaging/officialLinks/index.js';
import { buildTextMessage } from '../src/services/messaging/messages/index.js';
import { resolveSupportBrand } from '../src/config/brands/index.js';

test('essential text keeps a plain label while the official URL is delivered only as a link button', () => {
  const url='https://support.mrbrands.com/hc/article_attachments/49940639335188';
  const text=`Read the assembly steps before use. [Instruction manual](${url})`;
  const payload=buildTextMessage({text,brand:'Mr Brand'});
  assert.equal(payload.author.avatarUrl,resolveSupportBrand('mr-brand').avatarUrl);
  assert.ok(payload.author.avatarUrl);
  assert.equal(payload.content.markdownText,'Read the assembly steps before use. Instruction manual');
  assert.deepEqual(payload.content.actions,[{type:'link',text:'Instruction manual',uri:url}]);
  assert.equal(customerLinkMessage(text,'Mr Brand').text,text);
});

test('third-party, lookalike, credential, non-HTTPS and private attachment links are removed', () => {
  for (const url of ['https://mrbrands.com.evil.test/x','https://evil.test/?official=mrbrands.com','http://mrbrands.com/x',
    'https://user:password@mrbrands.com/x','https://mrbrands.com:9443/x','https://mrbrands.zendesk.com/attachments/token/private/x',
    'https://mrbrands.zendesk.com/sc/attachments/v2/private/x','javascript:alert(1)','//evil.test/x','https://www.amazon.com/product']) {
    assert.equal(isOfficialCustomerUrl(url,'Mr Brand'),false,url);
    const result=customerLinkMessage(`Essential explanation. [Resource](${url})`,'Mr Brand');
    assert.equal(result.links.length,0,url);
    assert.ok(!result.text.includes(url),result.text);
    assert.ok(result.text.includes('Essential explanation'));
  }
});

test('link actions do not change existing consent reply identifiers', () => {
  const payload=buildTextMessage({text:'Please choose.',quickReplies:['✅ Yes, Connect me to Agent','❌ No, Cancel']});
  assert.deepEqual(payload.content.actions.map(a=>a.payload),['_YES_CONNECT_ME_TO_AGENT','_NO_CANCEL']);
  assert.ok(payload.content.actions.every(a=>a.type==='reply'));
});

test('HTML and bare-www links cannot bypass the official-domain policy', () => {
  const result=customerLinkMessage('Useful explanation. <a href=//evil.test/x>Bad link</a> www.amazon.com/item <https://support.mrbrands.com/hc/en-us>','Mr Brand');
  assert.ok(!result.text.includes('evil.test'));
  assert.ok(!result.text.includes('amazon.com'));
  assert.ok(!result.text.includes('<a'));
  assert.equal(result.links[0].uri,'https://support.mrbrands.com/hc/en-us');
  const payload=buildTextMessage({brand:'Mr Brand',text:'Useful explanation. <a href="https://support.mrbrands.com/hc/en-us">Official help</a> <https://www.mrbrands.com/> www.comfortzoneproducts.com'});
  assert.equal(payload.content.markdownText,'Useful explanation. Official help Official website Official website');
  assert.deepEqual(payload.content.actions.map(action=>action.uri),[
    'https://support.mrbrands.com/hc/en-us','https://www.mrbrands.com/','https://www.comfortzoneproducts.com'
  ]);
});
