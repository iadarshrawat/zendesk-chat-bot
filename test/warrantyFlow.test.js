import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import sharp from 'sharp';
process.env.BOT_SUPPORT_MODE='live';
const {prepareCustomerInput}=await import('../src/services/warranty/index.js?flow-under-test');
const photo=await sharp({create:{width:20,height:20,channels:3,background:'white'}}).png().toBuffer();
const fixture={caseState:{},handoff:null,sent:[],forms:[],transfers:[],owner:'test-bot'};
fixture.prepare=async args=>prepareCustomerInput(args,{download:async()=>photo,extract:async content=>{
  const context=JSON.parse(content.at(-1).text);
  const text=context.customerText;
  if(text.includes('What happens'))return {intent:'information',facts:[],uploads:[]};
  const fact=(field,value,source='text')=>({field,value,evidence:value,source,confidence:'high',uploadIndex:source==='image'?0:null});
  return {intent:'claim',facts:content.some(b=>b.type==='image')?[fact('purchaseDate','2026-05-10','image'),fact('retailer','Example Store','image')]
    :[fact('model','EX100'),fact('issue','does not heat')],uploads:content.some(b=>b.type==='image')?[{index:0,kind:'receipt',readable:true,summary:'Synthetic receipt'}]:[]};
}});
globalThis.warrantyFlowFixture=fixture;
const modules=new Map([
  ['../src/services/warranty/index.js',`export async function prepareCustomerInput(args){return globalThis.warrantyFlowFixture.prepare(args);}`],
  ['../src/models/conversationState/index.js',`
    export async function loadConversationState(id, {onDegraded} = {}) {
      const f = globalThis.warrantyFlowFixture;
      if (f.failRead) { onDegraded?.(new Error('Synthetic state read outage')); return {}; }
      return structuredClone(f.caseState);
    }
    export async function saveConversationState(id, state) {
      const f = globalThis.warrantyFlowFixture;
      if (f.failSave) throw new Error('Synthetic state write outage');
      f.caseState = structuredClone(state);
    }`],
  ['../src/models/handoff/index.js',`export async function loadHandoff(){return structuredClone(globalThis.warrantyFlowFixture.handoff);} export async function saveHandoff(previous,next){const state={...next,revision:(previous?.revision||0)+1};globalThis.warrantyFlowFixture.handoff=structuredClone(state);return state;}`],
  ['../src/services/messaging/messages/index.js',`
    export async function getConversationHistory(){return '';}
    export async function sendTypingIndicator(){}
    export async function sendSunshineMessage(id,message){
      const f=globalThis.warrantyFlowFixture;
      f.proofAtSend = structuredClone(f.caseState.warranty?.uploads || []);
      f.sent.push(message);
      return {messages:[{id:'reply-'+f.sent.length}]};
    }
    export async function sendSunshineForm(id,fields){
      const f=globalThis.warrantyFlowFixture;
      f.forms.push(fields);
      return {messages:[{id:'form-'+f.forms.length}]};
    }`],
  ['../src/services/rag/replies/index.js',`export function getBrandFromWidgetId(){return 'Mr Brand';} export async function generateReplyWithClaude(){return {status:'conversation',reply:'A human reviews your receipt and product details before deciding the claim. Your prepared details are still available.',pendingQuestion:null,informationNeeded:'none',offerAgent:false,plan:{filters:{},topicChanged:false}};}`],
  ['../src/services/escalation/intent/index.js',`export async function wantsHumanSupport(){return false;}`],
  ['../src/api/zendesk/client/index.js',`export async function createZendeskClient(){return {};}`],
  ['../src/api/zendesk/customObjects/index.js',`export async function fetchEscalationCategories(){return {data:{custom_object_records:[]}};}`],
  ['../src/api/sunshine/client/index.js',`export function createSunshineClient(){return {};}`],
  ['../src/api/sunshine/conversations/index.js',`export async function passConversationControl(client,id,metadata){const f=globalThis.warrantyFlowFixture;f.transfers.push({id,metadata});f.owner='agentWorkspace';return { status: 200 };} export async function fetchSunshineConversation(client,id){return {data:{conversation:{id,activeSwitchboardIntegration:globalThis.warrantyFlowFixture.owner}}};}`],
  ['../src/services/businessHours/index.js',`export async function isWithinBusinessHours(){return {withinHours:true,verified:true};}`]
].map(([path,source])=>[new URL(path,import.meta.url).href,source]));
const hooks=registerHooks({load(url,context,next){return modules.has(url)?{format:'module',shortCircuit:true,source:modules.get(url)}:next(url,context);}});
const {processMessageEvent}=await import('../src/services/messaging/dispatch/index.js');
const {customerMessages}=await import('../src/lib/message/index.js');
test.after(()=>{hooks.deregister();delete globalThis.warrantyFlowFixture;});
let sequence=0;
function event(text,attachment=false){const id=String(++sequence);return {id:'event-'+id,createdAt:new Date().toISOString(),payload:{conversation:{id:'warranty-conversation',brandId:'test-brand',activeSwitchboardIntegration:'test-bot'},message:{id:'message-'+id,author:{type:'user',userId:'customer'},content:attachment?{type:'image',mediaUrl:'https://media.smooch.io/synthetic-receipt.jpg'}:{type:'text',text}}}};}

test('claim, image-only receipt, additional warranty question and confirmed form reach exactly one human transfer',async()=>{
  await processMessageEvent(event('I need a warranty claim for EX100. It does not heat.'));
  assert.equal(fixture.caseState.warranty.status,'collecting');
  assert.match(fixture.sent.at(-1).text,/receipt/);
  await processMessageEvent(event('',true));
  assert.equal(fixture.caseState.warranty.status,'ready_for_review');
  assert.ok(fixture.proofAtSend.some(file => file.kind === 'receipt' && file.readable));
  assert.equal(fixture.handoff.status,'offer_pending');
  assert.match(fixture.sent.at(-1).text,/EX100/);
  assert.match(fixture.sent.at(-1).text,/human must review/i);
  assert.match(fixture.sent.at(-1).text,/has not yet been submitted or approved/i);
  assert.equal(fixture.forms.length,0);
  await processMessageEvent(event('What happens during the warranty review?'));
  assert.match(fixture.sent.at(-1).text,/human reviews/i);
  assert.equal(fixture.caseState.warranty.details.model.value,'EX100');
  // A new explicit claim request reuses proof rather than requiring another upload.
  await processMessageEvent(event('Please continue my warranty claim'));
  assert.match(fixture.sent.at(-1).text,/received for human verification/);
  await processMessageEvent(event('yes'));
  assert.deepEqual(fixture.sent.at(-1).quickReplies,customerMessages.confirmationButtons);
  await processMessageEvent(event(customerMessages.confirmationButtons[0]));
  assert.equal(fixture.forms.length,1);
  const submission=event('');
  submission.payload.message.content={type:'formResponse',fields:[{name:'name',text:'Example Customer'},{name:'email',email:'customer@example.test'},
    {name:'category',select:[{name:fixture.handoff.data.categories[0].name}]},{name:'description',text:'Warranty review for EX100, receipt already uploaded.'}]};
  submission.payload.message.quotedMessage={message:{id:fixture.handoff.formMessageId}};
  await processMessageEvent(submission);
  await processMessageEvent(submission);
  assert.equal(fixture.transfers.length,1);
  assert.equal(fixture.handoff.status,'transferred');
});

test('a warranty upload retries when state is unavailable and acknowledges only persisted receipt evidence',async()=>{
  Object.assign(fixture,{caseState:{},handoff:null,sent:[],forms:[],transfers:[],owner:'test-bot'});
  await processMessageEvent(event('I want a warranty claim for EX100. It does not heat.'));
  const receipt=event('',true);
  fixture.failRead=true;
  await assert.rejects(processMessageEvent(receipt),/Synthetic state read outage/);
  fixture.failRead=false;
  fixture.failSave=true;
  await assert.rejects(processMessageEvent(receipt),/Synthetic state write outage/);
  assert.equal(fixture.sent.length,1);
  assert.equal(fixture.handoff,null);
  fixture.failSave=false;
  await processMessageEvent(receipt);
  assert.equal(fixture.sent.length,2);
  assert.match(fixture.sent.at(-1).text,/received for human verification/);
  assert.ok(fixture.proofAtSend.some(file=>file.readable && file.messageId===receipt.payload.message.id));
});
