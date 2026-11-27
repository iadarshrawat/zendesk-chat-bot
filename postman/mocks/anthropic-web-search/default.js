// Synthetic responses following the published Anthropic Messages/web-search
// contract. This mock makes no external calls and supplies no real product facts.
const http = require('node:http');
let requests = [];
const sourceUrl = 'https://manufacturer.example.com/products/tropic-breeze';
const manualUrl = 'https://manufacturer.example.com/manuals/example-model-100.pdf';
const result = {
  type: 'web_search_tool_result', tool_use_id: 'srvtoolu_test',
  content: [{ type: 'web_search_result', url: sourceUrl, title: 'Example product page', encrypted_content: 'unchanged-search-content' }]
};
const finding = {
  type: 'text', text: 'Example product: a dry air and fabric deodorizer.',
  citations: [{ type: 'web_search_result_location', url: sourceUrl, title: 'Example product page',
    cited_text: 'Dry air and fabric deodorizer.', encrypted_index: 'unchanged-citation-index' }]
};

function respond(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/__requests') return respond(res, 200, requests);
  if (req.method === 'POST' && req.url === '/__reset') {
    requests = [];
    return respond(res, 200, { reset: true });
  }
  if (req.method !== 'POST' || req.url !== '/v1/messages') return respond(res, 501, { error: 'Endpoint outside simulation scope' });
  let body = req.body;
  if (body == null) {
    const buffers = [];
    for await (const buffer of req) buffers.push(buffer);
    body = JSON.parse(Buffer.concat(buffers).toString());
  }
  if (typeof body === 'string') body = JSON.parse(body);
  if (!body.model || !body.max_tokens || !Array.isArray(body.messages) || !req.headers['x-api-key'] || !req.headers['anthropic-version']) {
    return respond(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid Messages request' } });
  }
  const content = body.messages[0].content;
  const context = JSON.parse(typeof content === 'string' ? content : content.at(-1).text);
  const scenario = /scenario:([a-z-]+)/.exec(context.customerText || context.customerQuestion || context.question)?.[1] || 'success';
  const research = body.tools?.some(tool => tool.name === 'web_search');
  const audit = body.system?.[0]?.text?.includes('You are an evidence auditor');
  requests.push({ scenario, research, audit, body });
  const message = (blocks, stopReason = 'end_turn') => respond(res, 200, {
    id: 'msg_simulated', type: 'message', role: 'assistant', model: body.model,
    content: blocks, stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 100 }
  });
  if (typeof body.system === 'string' && body.system.startsWith('Extract customer-provided support evidence.')) {
    if (scenario === 'evidence-rate-limit') return respond(res, 429, {type:'error',error:{type:'rate_limit_error',message:'Synthetic evidence rate limit'}});
    const images = Array.isArray(content) ? content.filter(block => block.type === 'image') : [];
    if (images.some(block => block.source?.type !== 'base64' || block.source?.media_type !== 'image/jpeg' || !block.source?.data)) {
      return respond(res, 400, {type:'error',error:{type:'invalid_request_error',message:'Invalid image source'}});
    }
    const facts=[];
    const fact=(field,value,source='text')=>({field,value,evidence:value,source,confidence:'high',...(source==='image'?{uploadIndex:0}:{})});
    if (context.customerText.includes('EX100')) facts.push(fact('model','EX100'));
    if (context.customerText.includes('does not heat')) facts.push(fact('issue','does not heat'));
    if (images.length) facts.push(fact('purchaseDate','2026-05-10','image'),fact('retailer','Example Store','image'));
    return message([{type:'text',text:JSON.stringify({intent:context.customerText.includes('warranty length')?'information':'claim',facts,
      uploads:images.length?[{index:0,kind:'receipt',readable:true,summary:'Synthetic Example Store receipt for EX100 on 2026-05-10.'}]:[],unavailable:[]})}]);
  }
  if (audit) {
    if (scenario === 'audit-unavailable') return respond(res, 503,
      { type: 'error', error: { type: 'overloaded_error', message: 'Synthetic audit outage' } });
    let verdict = { verified: true, sourceLabels: [], reason: 'no_factual_claims' };
    const unsupported = context.previousReply.includes('seven speeds') || context.previousReply.includes('covers all repairs') ||
      (context.replyStatus === 'answered' && context.requestedDocument === 'manual' &&
        !context.linkButtons.some(button => button.uri === manualUrl));
    if (unsupported) verdict = { verified: false, sourceLabels: [], reason: 'insufficient_evidence' };
    else if (context.replyStatus === 'answered') {
      verdict = { verified: true, sourceLabels: [context.allowedSourceLabels.at(-1)], reason: 'verified' };
    }
    return message([{ type: 'text', text: JSON.stringify(verdict) }]);
  }
  if (research) {
    const tool = body.tools[0];
    if (tool.type !== 'web_search_20250305' || tool.max_uses < 1 || body.output_config?.format) {
      return respond(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid search request' } });
    }
    if (scenario === 'rate-limit') return respond(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Synthetic rate limit' } });
    if (scenario === 'tool-error') return message([{ type: 'web_search_tool_result', tool_use_id: 'srvtoolu_test',
      content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } }]);
    if (scenario === 'no-results') return message([{ type: 'web_search_tool_result', tool_use_id: 'srvtoolu_test', content: [] }]);
    if (['manual', 'manual-clarify-loop', 'missing-manual-button', 'wrong-manual-type'].includes(scenario)) {
      return message([
        { ...result, content: [{ ...result.content[0], url: manualUrl, title: 'Example Model 100 instruction manual' }] },
        { type: 'text', text: 'The Example Model 100 instruction manual is available at the cited URL.', citations: [
          { ...finding.citations[0], url: manualUrl, title: 'Example Model 100 instruction manual', cited_text: 'Example Model 100 instruction manual.' }
        ] }
      ]);
    }
    if (scenario === 'wrong-fact') {
      const fanUrl = 'https://manufacturer.example.com/products/example-fan';
      const text = 'The Example Model 100 fan has three speeds.';
      return message([
        { ...result, content: [{ ...result.content[0], url: fanUrl, title: 'Synthetic fan specifications' }] },
        { type: 'text', text, citations: [{ ...finding.citations[0], url: fanUrl,
          title: 'Synthetic fan specifications', cited_text: text }] }
      ]);
    }
    if (scenario === 'exposure-content') {
      const exposureUrl = 'https://manufacturer.example.com/products/cz499r';
      const text = 'The supplied warning does not establish product-specific exposure conditions.';
      return message([
        { ...result, content: [{ ...result.content[0], url: exposureUrl, title: 'Synthetic product warning information' }] },
        { type: 'text', text, citations: [{ ...finding.citations[0], url: exposureUrl,
          title: 'Synthetic product warning information', cited_text: text }] }
      ]);
    }
    if (scenario === 'pause') {
      if (body.messages.length === 1) return message([{
        type: 'server_tool_use', id: 'srvtoolu_test', name: 'web_search', input: { query: 'Example product' }
      }, result], 'pause_turn');
      const preserved = body.messages[1]?.content?.find(block => block.type === 'web_search_tool_result');
      if (preserved?.content[0]?.encrypted_content !== 'unchanged-search-content') {
        return respond(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'Continuation changed encrypted content' } });
      }
      return message([finding]);
    }
    return message([result, finding]);
  }

  const hasWebEvidence = context.retrieval.evidence.includes('PUBLIC WEB RESEARCH');
  const answer = {
    status: 'insufficient', reply: 'I could not confirm that product detail.', sourceLabels: [],
    pendingQuestion: null, offerAgent: false, informationNeeded: 'knowledge'
  };
  if (hasWebEvidence || ['local-success', 'answer-stray-customer', 'audit-unavailable',
    'wrong-fact', 'missing-manual-button', 'wrong-manual-type'].includes(scenario)) {
    answer.status = 'answered';
    answer.informationNeeded = 'none';
    answer.reply = 'Example product: a dry air and fabric deodorizer.';
    answer.sourceLabels = [context.retrieval.allowedSourceLabels.at(-1)];
    if (['manual', 'manual-clarify-loop', 'missing-manual-button', 'wrong-manual-type'].includes(scenario)) {
      answer.reply = hasWebEvidence ? `Here is the [instruction manual](${manualUrl}).`
        : scenario === 'wrong-manual-type' ? `Here is the [instruction manual](${sourceUrl}).`
          : 'The instruction manual is available below.';
    }
    if (scenario === 'wrong-fact') answer.reply = hasWebEvidence ? 'The fan has three speeds.' : 'The fan has seven speeds.';
    if (scenario === 'answer-stray-customer') answer.informationNeeded = 'customer';
    if (scenario === 'exposure-content') answer.reply = 'The supplied warning does not establish product-specific exposure conditions.';
  } else if (scenario === 'conversation-claim') {
    answer.status = 'conversation';
    answer.informationNeeded = 'none';
    answer.reply = 'Our warranty covers all repairs for five years.';
  } else if (['clarify', 'clarify-missing-pending'].includes(scenario)) {
    answer.status = 'clarify';
    answer.reply = 'Which product model do you have?';
    answer.pendingQuestion = scenario === 'clarify' ? answer.reply : null;
    answer.informationNeeded = 'customer';
  } else if (scenario === 'missing-pending' ||
    (scenario === 'recovery-missing-pending' && context.retrieval.evidence.includes('Expanded local evidence'))) {
    answer.informationNeeded = 'customer';
  } else if (scenario === 'manual-clarify-loop') {
    answer.status = 'clarify';
    answer.informationNeeded = 'customer';
    answer.reply = 'I do not have a manual link. Would you like usage help or help requesting a manual?';
    answer.pendingQuestion = 'Would you like usage help or help requesting a manual?';
  }
  return message([{ type: 'text', text: JSON.stringify(answer) }]);
}).listen(process.env.PORT || 4500);
