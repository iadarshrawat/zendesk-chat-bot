import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeConversationEvents, detectMonitoringSessions, isEscalatedMonitoringSession } from '../src/services/monitoring/sessions/index.js';
import { buildMonitoringEvaluationInput, evaluateSession, parseMonitoringEvaluation } from '../src/services/monitoring/evaluation/index.js';
import { groundCustomerIntent, compatibleIntentProducts } from '../src/common/monitoring/intent/index.js';

const gap = 2 * 60 * 60 * 1000;
const start = Date.parse('2026-11-20T10:00:00Z');
const message = (id, speaker, offset, text) => ({ id, speaker, at: start + offset, text });

test('a later human email cannot replace the outcome of an earlier completed AI session', () => {
  const messages = [message('a','Customer',0,'How do I claim warranty?'), message('b','Bot',1000,'Here are the steps.'),
    message('c','Agent',gap + 1000,'I approved your replacement.'), message('d','Customer',gap + 2000,'Thank you'), message('e','Agent',gap + 3000,'You are welcome')];
  const sessions = detectMonitoringSessions(messages, gap);
  assert.equal(sessions.length,2);
  assert.deepEqual(sessions[0].messages.map(m=>m.id),['a','b']);
  assert.equal(isEscalatedMonitoringSession(sessions[0],['escalated_to_agent']),false);
  assert.equal(isEscalatedMonitoringSession(sessions[1]),true);
  const input=buildMonitoringEvaluationInput({ticket:{id:1},session:sessions[0],ticketMessages:messages});
  assert.deepEqual(input.ticket_conversation.map(m=>m.id),['a','b']);
});

test('a future bot reply does not turn an unanswered earlier session into scorable evidence', async () => {
  const messages=[message('a','Customer',0,'Help'),message('b','Bot',gap+1000,'Later answer')];
  const [session]=detectMonitoringSessions(messages,gap);
  assert.equal((await evaluateSession({id:1,tags:[]},session,messages)).customer_satisfaction,'insufficient_data');
});

test('business messages with agent subtype are human evidence and attachment-only turns remain readable', () => {
  const events=[{id:'a',type:'Messaging::ConversationMessage',created_at:new Date(start).toISOString(),author:{type:'user'},content:{type:'image',mediaUrl:'https://media.smooch.io/receipt.jpg'}},
    {id:'b',type:'Messaging::ConversationMessage',created_at:new Date(start+1).toISOString(),author:{type:'business',subtypes:['agent']},content:{text:'Human reply'}}];
  const messages=normalizeConversationEvents(events,1);
  assert.equal(messages[0].text,'[attachment shared]');
  assert.equal(messages[1].speaker,'Agent');
});

test('a completed information answer can be satisfied while later human work remains necessary', () => {
  const result=parseMonitoringEvaluation(JSON.stringify({customer_satisfaction:'satisfied',human_required:true,follow_up_required:true,
    confidence:'medium',reason:'The requested claim steps were supplied; approval still needs human review.',key_issue:'Warranty steps',customer_intent:null}));
  assert.equal(result.customer_satisfaction,'satisfied');
  assert.equal(result.human_required,true);
  assert.throws(()=>parseMonitoringEvaluation('{"customer_satisfaction":"satisfied"}'));
});

test('monitoring rejects a wrong product model even when an intent has valid JSON and a plausible title', () => {
  const messages=[message('a','Customer',0,'I need the CZ360BK instruction manual.'),message('b','Bot',1,'I cannot find that manual.')];
  const [session]=detectMonitoringSessions(messages,gap);
  assert.throws(()=>groundCustomerIntent({product:'Comfort Zone CZ260EREC 10,000W Heater'},{session,ticketMessages:messages}),{code:'MONITORING_INVALID_INTENT'});
  assert.equal(groundCustomerIntent({product:'Comfort Zone CZ360BK'},{session,ticketMessages:messages}).product,'Comfort Zone CZ360BK');
  assert.equal(compatibleIntentProducts('CZ260EREC','CZ360BK'),false);
  assert.equal(compatibleIntentProducts(null,'CZ360BK'),false);
  assert.equal(compatibleIntentProducts('Comfort Zone CZ360BK','CZ360BK'),true);
});
