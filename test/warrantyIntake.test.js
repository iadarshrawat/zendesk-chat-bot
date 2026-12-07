import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { normalizeWarranty, mergeWarrantyEvidence, warrantyIntakeReply } from '../src/common/messaging/warranty/index.js';
import { prepareCustomerInput } from '../src/services/warranty/index.js';
import { attachmentContent, downloadAttachment, isTrustedAttachmentUrl } from '../src/services/messaging/attachments/index.js';
import { normalizeConversationState, updateConversationState } from '../src/common/messaging/context/index.js';

const fact=(field,value,source='text',extra={})=>({field,value,evidence:value,source,confidence:'high',...extra});
const photo=await sharp({create:{width:20,height:20,channels:3,background:'white'}}).png().toBuffer();
const msg=(id,text,media=false)=>({id,content:media?{type:'image',mediaUrl:'https://media.smooch.io/photo.png',text}:{type:'text',text}});

test('claim intake retains model/issue and asks for receipt, then prepares human review without approving', async () => {
  const text='I want a warranty claim for EX100. It does not heat. Bought 2026-05-10 from Example Store.';
  let prepared=await prepareCustomerInput({message:msg('one',text),text,state:{}},{extract:async()=>({intent:'claim',facts:[fact('model','EX100'),fact('issue','does not heat'),fact('purchaseDate','2026-05-10'),fact('retailer','Example Store')],uploads:[]})});
  assert.match(prepared.result.reply,/receipt/);
  assert.equal(prepared.result.offerAgent,false);
  let state=normalizeConversationState({...prepared.state,pendingQuestion:prepared.result.pendingQuestion});
  prepared=await prepareCustomerInput({message:msg('two','Here is my receipt',true),text:'Here is my receipt',state},{download:async()=>photo,
    extract:async content=>{assert.ok(content.some(b=>b.type==='image' && b.source.media_type==='image/jpeg'));
      return {intent:'claim',facts:[],uploads:[{index:0,kind:'receipt',readable:true,summary:'Example Store purchase receipt for EX100, 2026-05-10.'}]};}});
  assert.equal(prepared.state.warranty.status,'ready_for_review');
  assert.equal(prepared.result.offerAgent,true);
  assert.match(prepared.result.reply,/human must review/i);
  assert.match(prepared.result.reply,/has not yet been submitted or approved/);
  assert.match(prepared.result.reply,/EX100/);
  assert.equal(JSON.stringify(prepared.state).includes('base64'),false);
  assert.equal(JSON.stringify(prepared.state).includes('media.smooch.io'),false);
});

test('receipt and label conflicts are surfaced, manufacture dates never satisfy purchase-date intake', () => {
  let state=mergeWarrantyEvidence({}, {intent:'claim',facts:[fact('model','EX100'),fact('issue','not working'),fact('purchaseDate','May 10, 2026')],uploads:[]},
    {text:'EX100 not working May 10, 2026',messageId:'one'});
  state=mergeWarrantyEvidence(state,{intent:'claim',facts:[fact('purchaseDate','2026-05-11','image',{uploadIndex:0}),fact('manufactureDate','07/24','image',{uploadIndex:0})],uploads:[{index:0,kind:'receipt',readable:true}]},
    {text:'receipt',messageId:'two',files:[{index:0,name:'receipt.png'}]});
  assert.equal(state.details.purchaseDate.value,'May 10, 2026');
  assert.equal(state.details.manufactureDate.value,'07/24');
  assert.match(warrantyIntakeReply(state).result.reply,/details differ/);
  state=mergeWarrantyEvidence(state,{intent:'claim',facts:[fact('purchaseDate','2026-05-11','text',{evidence:'Correction: 2026-05-11',correction:true})]},
    {text:'Correction: 2026-05-11',messageId:'three'});
  assert.equal(state.conflicts.length,0);
  assert.equal(state.details.purchaseDate.value,'2026-05-11');
});

test('missing receipt and label can reach human review without an endless request loop', () => {
  const state=normalizeWarranty({status:'collecting',details:{issue:{value:'no heat',source:'text'}},unavailable:['model','receipt','purchaseDate','retailer']});
  const result=warrantyIntakeReply(state);
  assert.equal(result.state.status,'ready_for_review');
  assert.equal(result.result.offerAgent,true);
  assert.match(result.result.reply,/customer cannot supply/);
});

test('unsupported image facts and invented text facts never become stored purchase proof', () => {
  const state=mergeWarrantyEvidence({}, {intent:'claim',facts:[fact('model','INVENTED'),fact('purchaseDate','2026-05-10','image',{uploadIndex:9}),
    fact('retailer','Unknown','image',{uploadIndex:0,confidence:'low'})],uploads:'bad data'},
    {text:'I need help',messageId:'one',files:[{index:0,name:'image.jpg',failure:'ATTACHMENT_UNAVAILABLE'}]});
  assert.deepEqual(state.details,{});
  assert.equal(state.uploads[0].readable,false);
});

test('a general warranty question or an unrelated follow-up does not start claim intake', async () => {
  for(const intent of ['information','new_topic']){
    const text='What is the warranty period?';
    const prepared=await prepareCustomerInput({message:msg('one',text),text,state:{}},{extract:async()=>({intent,facts:[],uploads:[]})});
    assert.equal(prepared.result,null);
    assert.equal(prepared.state.warranty?.status || 'none','none');
  }
});

test('unreadable files keep the known model and identify the specific next way to provide details', async () => {
  const prepared=await prepareCustomerInput({message:msg('one','',true),state:{productReference:'EX100'}},{download:async()=>{throw new Error('HTTP 403');},extract:async()=>({intent:'other',facts:[],uploads:[]})});
  assert.match(prepared.result.reply,/still have the model as EX100/);
  assert.match(prepared.result.reply,/JPEG, PNG or PDF/);
  assert.equal(prepared.state.warranty.uploads[0].failure,'ATTACHMENT_UNAVAILABLE');
});

test('attachment download denies untrusted sources and redirects before a second network request', async () => {
  let calls=0;
  await assert.rejects(downloadAttachment({url:'https://evil.test/secret'},{get:async()=>{calls++;}}),{code:'ATTACHMENT_HOST_NOT_ALLOWED'});
  assert.equal(calls,0);
  await assert.rejects(downloadAttachment({url:'https://media.smooch.io/image'},{get:async()=>{calls++;return {status:302,headers:{location:'http://127.0.0.1/admin'}};}}),{code:'ATTACHMENT_HOST_NOT_ALLOWED'});
  assert.equal(calls,1);
  assert.equal(isTrustedAttachmentUrl('https://media.smooch.io.evil.test/a'),false);
  assert.equal(isTrustedAttachmentUrl('https://media.smooch.io@evil.test/a'),false);
});

test('large phone photos are resized and non-image HTML is rejected rather than sent as image content', async () => {
  const bytes=await sharp({create:{width:3500,height:3000,channels:3,background:'white'}}).png().toBuffer();
  const block=await attachmentContent(bytes);
  const metadata=await sharp(Buffer.from(block.source.data,'base64')).metadata();
  assert.ok(metadata.width<=2500 && metadata.height<=2500);
  await assert.rejects(attachmentContent(Buffer.from('<html>Sign in</html>')),{code:'ATTACHMENT_UNSUPPORTED_OR_DAMAGED'});
});

test('an unrelated product topic cannot overwrite or erase an already collected warranty receipt', async () => {
  const warranty=normalizeWarranty({status:'ready_for_review',details:{model:{value:'EX100',source:'text'}},uploads:[{messageId:'one',name:'receipt.png',kind:'receipt',readable:true,summary:'Receipt received'}]});
  const prepared=await prepareCustomerInput({message:msg('two','Tell me about model OTHER200'),text:'Tell me about model OTHER200',state:{warranty}},
    {extract:async()=>({intent:'new_topic',facts:[fact('model','OTHER200')],uploads:[]})});
  assert.equal(prepared.result,null);
  assert.equal(prepared.state.warranty.details.model.value,'EX100');
  const next=updateConversationState(prepared.state,'Tell me about model OTHER200',{topicChanged:true,filters:{productName:'OTHER200'}},{status:'answered'});
  assert.equal(next.warranty.uploads[0].name,'receipt.png');
  assert.equal(next.productReference,'OTHER200');
});

test('readable legacy receipt persists after a failed replay and more photos than the history limit', () => {
  const receipt = {messageId:'old-receipt',name:'receipt.png',kind:'receipt',readable:true,summary:'Example Store purchase'};
  let state = normalizeWarranty({status:'ready_for_review',details:{
    model:{value:'EX100',source:'text'},issue:{value:'does not heat',source:'text'},
    purchaseDate:{value:'2026-05-10',source:'image'},retailer:{value:'Example Store',source:'image'}
  },uploads:[receipt]});
  state = mergeWarrantyEvidence(state,{intent:'claim'},{
    text:'',messageId:'old-receipt',files:[{index:0,name:'receipt.png',failure:'ATTACHMENT_UNAVAILABLE'}]
  });
  for(let i=0;i<17;i++){
    state=mergeWarrantyEvidence(state,{intent:'claim',uploads:[{index:0,kind:'damage',readable:true,summary:'Visible casing'}]},
      {text:'',messageId:`photo-${i}`,files:[{index:0,name:'photo.png'}]});
    state=normalizeConversationState(JSON.parse(JSON.stringify({warranty:state}))).warranty;
  }
  assert.equal(state.uploads.length,12);
  assert.equal(state.uploads[0].messageId,'old-receipt');
  assert.equal(state.uploads.at(-1).messageId,'photo-16');
  const prepared=warrantyIntakeReply(state);
  assert.equal(prepared.state.status,'ready_for_review');
  assert.match(prepared.result.reply,/received for human verification/);
  assert.doesNotMatch(prepared.result.reply,/Please upload/);
});

test('same-name files keep separate upload identities and an explicitly new claim clears old proof', async () => {
  const original=mergeWarrantyEvidence({},{
    intent:'claim',uploads:[{index:0,kind:'receipt',readable:true},{index:1,kind:'label',readable:true}]
  },{text:'',messageId:'two-files',files:[{index:0,name:'photo.png'},{index:1,name:'photo.png'}]});
  assert.deepEqual(original.uploads.map(file=>[file.uploadIndex,file.kind]),[[0,'receipt'],[1,'label']]);
  const text='Start a different warranty claim for NEW200.';
  const next=await prepareCustomerInput({message:msg('new-case',text),text,state:{warranty:original}},
    {extract:async()=>({intent:'claim',newClaim:true,facts:[fact('model','NEW200')],uploads:[]})});
  assert.equal(next.state.warranty.details.model.value,'NEW200');
  assert.deepEqual(next.state.warranty.uploads,[]);
  assert.doesNotMatch(next.result.reply,/received for human verification/);
});
