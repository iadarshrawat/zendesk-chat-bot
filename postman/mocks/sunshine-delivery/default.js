// Local transport scenarios only. No customer data or real messages are used.
const http = require('node:http');
let accepted = [];
let transfers = [];
function respond(res, status, value) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}
http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/__reset') {
    accepted = [];
    transfers = [];
    return respond(res, 200, { reset: true });
  }
  if (req.method === 'GET' && req.url === '/__accepted') return respond(res, 200, accepted);
  if (req.method === 'GET' && req.url === '/__transfers') return respond(res, 200, transfers);
  if (req.method === 'GET' && /\/messages$/.test(req.url)) return respond(res, 200, { messages: [
    { id: 'previous', author: { type: 'user' }, content: { text: 'Previous product question.' } },
    { id: 'message-simulation', author: { type: 'user' }, content: { text: 'Tell me about the product.' } }
  ] });
  if (req.method === 'GET' && /\/conversations\/[^/]+$/.test(req.url)) {
    const id = req.url.split('/').at(-1);
    return respond(res, 200, { conversation: { id, activeSwitchboardIntegration:
      transfers.some(transfer => transfer.conversationId === id) ? 'zd-agentWorkspace' : 'simulation-bot' } });
  }
  if (req.method === 'POST' && /\/activity$/.test(req.url)) return respond(res, 200, {});
  if (req.method !== 'POST' || !/\/(?:messages|passControl)$/.test(req.url)) return respond(res, 501, { error: 'Outside simulation scope' });
  let body = req.body;
  if (body == null) {
    const buffers = [];
    for await (const buffer of req) buffers.push(buffer);
    body = JSON.parse(Buffer.concat(buffers).toString());
  }
  if (typeof body === 'string') body = JSON.parse(body);
  if (!req.headers.authorization) return respond(res, 401, { error: 'Missing simulation authentication' });
  if (req.url.endsWith('/passControl')) {
    if (body.switchboardIntegration !== 'zd-agentWorkspace' ||
      body.metadata?.['dataCapture.systemField.group_id'] !== '731042' ||
      Object.hasOwn(body.metadata, 'dataCapture.systemField.groupId')) {
      return respond(res, 400, { error: 'Invalid group routing metadata' });
    }
    transfers.push({ conversationId: req.url.split('/').at(-2), body });
    return respond(res, 200, {});
  }
  const validContent = body.content?.type === 'text' && body.content.markdownText ||
    body.content?.type === 'form' && body.content.text && Array.isArray(body.content.fields);
  if (!validContent) return respond(res, 400, { error: 'Invalid message request' });
  const scenario = req.headers['x-test-sunshine-case'];
  if (scenario === 'request-timeout') return respond(res, 408, { error: 'Synthetic request timeout' });
  if (scenario === 'rate-limited') return respond(res, 429, { error: 'Synthetic rate limit' });
  const message = { id: `msg_simulated_${accepted.length + 1}`, content: body.content };
  accepted.push(message);
  const delay = scenario === 'slow-success' ? 3500 : scenario === 'ambiguous-timeout' ? 1000 : 0;
  setTimeout(() => respond(res, 201, { messages: [message] }), delay);
}).listen(process.env.PORT || 4501);
