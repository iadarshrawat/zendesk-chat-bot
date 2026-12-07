import assert from 'node:assert/strict';
import test from 'node:test';
import { createReplyPipeline } from '../src/services/rag/replyPipeline/index.js';
import { generationFallback } from '../src/services/messaging/events/index.js';

test('an expanded-search timeout preserves the valid specific help already generated', async () => {
  const error=Object.assign(new Error('deadline'),{code:'BOT_RESPONSE_TIMEOUT',timeoutStage:'claude.web_search'});
  const reply='The supplied warning does not describe which component contains the chemical. Product-specific confirmation is still needed.';
  let partial;
  const pipeline=createReplyPipeline({retrieveKnowledge:async()=>({plan:{intent:'knowledge',documentRequest:'none',filters:{}},
    sources:[{label:'SOURCE 1',type:'document'}],context:'A warning with missing product-specific detail.',products:[],chunks:[],errors:[],hasResults:true,recoveryAttempted:false}),
    recoverKnowledge:async rag=>({...rag,recoveryAttempted:true}),searchWeb:async()=>{throw error;},
    generateAnswer:async()=>({content:[{type:'text',text:JSON.stringify({status:'insufficient',reply,sourceLabels:['SOURCE 1'],pendingQuestion:null,informationNeeded:'knowledge',offerAgent:false})}]}),
    logger:{log(){},warn(){}}});
  await assert.rejects(pipeline('Mr Brand','','Which part contains the chemical?',{detailed:true,onProgress:value=>{partial=value;}}),{code:'BOT_RESPONSE_TIMEOUT'});
  const fallback=generationFallback(error,{partialResult:partial});
  assert.equal(fallback.result.reply,reply);
  assert.equal(fallback.reason,'useful_reply_preserved');
});

test('fallbacks identify the pending resource and preserve the supplied model without exposing errors', () => {
  const result=generationFallback(Object.assign(new Error('secret upstream body'),{code:'BOT_RESPONSE_TIMEOUT'}),{
    question:'Please send the manual',state:{productReference:'CZ799BK-EC',requestedDocument:'manual'}}).result;
  assert.match(result.reply,/requested instruction manual for CZ799BK-EC/);
  assert.match(result.reply,/do not need to repeat the model/);
  assert.ok(!result.reply.includes('secret'));
  assert.equal(result.offerAgent,true);
});
