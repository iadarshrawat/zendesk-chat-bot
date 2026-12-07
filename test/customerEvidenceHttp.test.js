import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';

const baseUrl=process.env.WEB_SEARCH_SIM_BASE_URL;
test('production receipt intake serializes images through the real Claude SDK over HTTP', {skip:!baseUrl},async t=>{
  assert.ok(['127.0.0.1','localhost'].includes(new URL(baseUrl).hostname));
  process.env.ANTHROPIC_API_KEY='simulation-only-key';
  process.env.ANTHROPIC_BASE_URL=baseUrl;
  process.env.CLAUDE_MODEL='claude-sonnet-5';
  const {prepareCustomerInput}=await import('../src/services/warranty/index.js');
  const image=await sharp({create:{width:30,height:20,channels:3,background:'white'}}).png().toBuffer();
  const makeMessage=(id,text,attachment=false)=>({id,content:attachment?{type:'image',text,mediaUrl:'https://media.smooch.io/synthetic-receipt.png'}:{type:'text',text}});
  let state={};
  await t.test('text request asks for proof, then uploaded proof prepares human review',async()=>{
    await fetch(`${baseUrl}/__reset`,{method:'POST'});
    const text='I want a warranty claim for EX100. It does not heat.';
    let result=await prepareCustomerInput({message:makeMessage('one',text),text,state});
    state={...result.state,pendingQuestion:result.result.pendingQuestion};
    assert.match(result.result.reply,/receipt/);
    result=await prepareCustomerInput({message:makeMessage('two','Receipt attached',true),text:'Receipt attached',state},{download:async()=>image});
    state=result.state;
    assert.equal(state.warranty.status,'ready_for_review');
    assert.match(result.result.reply,/human must review/i);
    assert.equal(result.result.offerAgent,true);
    const requests=await(await fetch(`${baseUrl}/__requests`)).json();
    assert.equal(requests.length,2);
    const blocks=requests[1].body.messages[0].content;
    assert.ok(blocks.some(block=>block.type==='image'&&block.source.type==='base64'));
    assert.equal(requests[1].body.tools,undefined);
    assert.equal(JSON.stringify(state).includes('base64'),false);
  });
  await t.test('provider outage preserves the known model and receipt task',async()=>{
    const result=await prepareCustomerInput({message:makeMessage('three','scenario:evidence-rate-limit'),text:'scenario:evidence-rate-limit',
      state:{...state,warranty:{...state.warranty,status:'collecting',uploads:[]}}});
    assert.equal(result.state.warranty.details.model.value,'EX100');
    assert.match(result.result.reply,/receipt/);
    assert.equal(result.result.offerAgent,false);
  });
  await t.test('a later information question remains available without restarting claim intake',async()=>{
    const text='What is the warranty length?';
    const result=await prepareCustomerInput({message:makeMessage('four',text),text,state});
    assert.equal(result.result,null);
    assert.equal(result.state.warranty.status,'ready_for_review');
  });
});
