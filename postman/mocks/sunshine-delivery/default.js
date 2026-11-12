// Local transport scenarios only. No customer data or real messages are used.
const http = require('node:http');
let accepted = [];
function respond(res, status, value) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}
http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/__reset') {
    accepted = [];
    return respond(res, 200, { reset: true });
  }
  if (req.method === 'GET' && req.url === '/__accepted') return respond(res, 200, accepted);
  if (req.method === 'GET' && /\/messages$/.test(req.url)) return respond(res, 200, { messages: [
    { id: 'previous', author: { type: 'user' }, content: { text: 'Previous product question.' } },
    { id: 'message-simulation', author: { type: 'user' }, content: { text: 'Tell me about the product.' } }
  ] });
  if (req.method === 'POST' && /\/activity$/.test(req.url)) return respond(res, 200, {});
  if (req.method !== 'POST' || !/\/messages$/.test(req.url)) return respond(res, 501, { error: 'Outside simulation scope' });
  let body = req.body;
  if (body == null) {
    const buffers = [];
    for await (const buffer of req) buffers.push(buffer);
    body = JSON.parse(Buffer.concat(buffers).toString());
  }
  if (typeof body === 'string') body = JSON.parse(body);
  if (!body.content?.markdownText || !req.headers.authorization) return respond(res, 400, { error: 'Invalid message request' });
  const scenario = req.headers['x-test-sunshine-case'];
  const message = { id: `msg_simulated_${accepted.length + 1}`, content: body.content };
  accepted.push(message);
  const delay = scenario === 'slow-success' ? 3500 : scenario === 'ambiguous-timeout' ? 1000 : 0;
  setTimeout(() => respond(res, 201, { messages: [message] }), delay);
}).listen(process.env.PORT || 4501);
