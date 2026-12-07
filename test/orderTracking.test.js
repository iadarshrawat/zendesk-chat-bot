import assert from 'node:assert/strict';
import test from 'node:test';
import {
  carrierTracking,
  isCarrierTrackingUrl,
  isOrderStatusQuestion,
  isTrackingNumberMessage,
  orderReferenceCandidates,
  parseCsv,
  parseOrderFeed
} from '../src/common/messaging/orders/index.js';
import { prepareOrderReply, refreshOrderFeed, resetOrderFeed, lookupOrder, noteOrderNumberRequest } from '../src/services/orders/index.js';
import { buildTextMessage } from '../src/services/messaging/messages/index.js';
import { normalizeConversationState, updateConversationState } from '../src/common/messaging/context/index.js';
import { customerMessages } from '../src/lib/message/index.js';

const FEED = [
  'PO,Tracking,Carrier',
  '12345678,1Z999AA10123456784,UPSN',
  '12345678,1Z999AA10123456785,UPSN',
  '12345678,1Z999AA10123456785,UPSN',
  '"98765432-A",123456789012,FDEG',
  '4321,9400100000000000000000,USPS',
  '55555555,D10012345678901,ONTR',
  '66666666,ABCDEFGH1234,XXXX',
  ',1Z999AA10123456799,UPSN',
  '77777777,bad tracking!,UPSN'
].join('\r\n');

async function loadFeed() {
  process.env.ORDER_FEED_URL = 'https://feed.example.test/orders.csv';
  resetOrderFeed();
  await refreshOrderFeed({ fetchFeed: async () => FEED });
}

test('order-status questions are recognized without catching purchases, damage or address changes', () => {
  for (const text of ['where is my order', "Where's my order?", 'track order INV123456', 'Order 1234 still no information on delivery date',
    'order status', 'has my order shipped yet?', 'when will my order arrive', "my package hasn't arrived", "I haven't received my order",
    "what's the status of PO 12345678", 'Order #1234', '1234 my order number', 'is my order on the way?', 'has my fan shipped',
    'i want to know about my order', 'I have a question about my order', 'help with my order', 'my order?', 'order inquiry',
    'did you ship my order', 'when will I get my package']) {
    assert.equal(isOrderStatusQuestion(text), true, text);
  }
  for (const text of ['could I order two more slider extender panels?', "I'm trying to order a replacement heating element",
    'I was sent a different product that what I ordered', 'I ordered the heater October 9, 2025', 'my package arrived damaged',
    'it arrived missing the remote', 'need to change shipping address', 'where is the PO box address', 'status of my warranty claim',
    'help with the order of assembly', 'I need help with my heater', 'I have a question about my order, it arrived damaged']) {
    assert.equal(isOrderStatusQuestion(text), false, text);
  }
});

test('only labelled numbers, or a bare reply to our question, are read as order numbers', () => {
  assert.deepEqual(orderReferenceCandidates('Lot number PO#12345'), ['12345']);
  assert.deepEqual(orderReferenceCandidates('track order INV123456'), ['INV123456', '123456']);
  assert.deepEqual(orderReferenceCandidates('1234 my order number'), ['1234']);
  assert.deepEqual(orderReferenceCandidates("it's #123456789-A", { awaiting: true }), ['123456789-A']);
  // Dates, phone numbers and unprompted numbers are never guessed as orders.
  assert.deepEqual(orderReferenceCandidates('call me at 929-365-0130'), []);
  assert.deepEqual(orderReferenceCandidates('I ordered it on 10/09/2025', { awaiting: true }), []);
  assert.deepEqual(orderReferenceCandidates('12345678'), []);
  // A pasted carrier tracking number needs no prompt; a serial number in a sentence is not one.
  assert.deepEqual(orderReferenceCandidates('9334610579500004316136'), ['9334610579500004316136']);
  assert.deepEqual(orderReferenceCandidates('my tracking number is 1Z999AA10123456784'), ['1Z999AA10123456784']);
  assert.equal(isTrackingNumberMessage('9334610579500004316136'), true);
  assert.equal(isTrackingNumberMessage('my serial is 123456789012345'), false);
  assert.equal(isTrackingNumberMessage('3410'), false);
});

test('the feed parser handles quotes and CRLF, merges packages and rejects a non-CSV page', () => {
  assert.deepEqual(parseCsv('a,"b ""x"", c"\r\n1,2\n'), [['a', 'b "x", c'], ['1', '2']]);
  const feed = parseOrderFeed(FEED);
  // Seven valid rows (the blank PO and malformed tracking rows are skipped); the duplicate package is listed once.
  assert.equal(feed.rows, 7);
  assert.equal(feed.orders.get('12345678').shipments.length, 2);
  assert.equal(feed.orders.get('98765432A'), feed.orders.get('98765432-A'));
  assert.throws(() => parseOrderFeed('<html><body>Login</body></html>'), /PO and Tracking columns/);
  assert.deepEqual(carrierTracking('FDEG', '123456789012'), { name: 'FedEx', url: 'https://www.fedex.com/fedextrack/?trknbr=123456789012' });
  assert.equal(carrierTracking('XXXX', 'ABCDEFGH1234').url, null);
  assert.equal(isCarrierTrackingUrl('https://www.ups.com/track?tracknum=1Z999AA10123456784'), true);
  assert.equal(isCarrierTrackingUrl('https://www.ups.com.evil.test/track?tracknum=1Z999AA10123456784'), false);
  assert.equal(isCarrierTrackingUrl('https://www.ups.com/track?tracknum=%3Cscript%3E'), false);
});

test('asking, finding and listing tracking for an order', async () => {
  await loadFeed();
  let turn = await prepareOrderReply({ text: 'where is my order?', state: {} });
  assert.equal(turn.result.status, 'clarify');
  assert.equal(turn.result.reply, customerMessages.orderNumberRequest);
  assert.equal(turn.state.order.awaiting, true);

  turn = await prepareOrderReply({ text: '12345678', state: turn.state });
  assert.equal(turn.result.status, 'answered');
  assert.equal(turn.result.offerAgent, false);
  assert.match(turn.result.reply, /Tracking for order 12345678/);
  assert.match(turn.result.reply, /2 tracking numbers/);
  assert.match(turn.result.reply, /UPS: 1Z999AA10123456784/);
  assert.match(turn.result.reply, /Tap a tracking button below/);
  assert.deepEqual(turn.result.trackingLinks.map(link => link.uri), [
    'https://www.ups.com/track?tracknum=1Z999AA10123456784', 'https://www.ups.com/track?tracknum=1Z999AA10123456785'
  ]);
  assert.deepEqual(turn.state.order, { awaiting: false, recent: 3, asks: 0, lookups: 1, notFound: 0 });

  // A hyphen-less spelling finds the stored PO; an unknown carrier still lists its number.
  const fedex = await prepareOrderReply({ text: 'status of PO 98765432A', state: {} });
  assert.match(fedex.result.reply, /order 98765432-A/);
  assert.match(fedex.result.trackingLinks[0].uri, /^https:\/\/www\.fedex\.com\//);
  const unknown = await prepareOrderReply({ text: 'where is order 66666666', state: {} });
  assert.equal(unknown.result.trackingLinks.length, 0);
  assert.match(unknown.result.reply, /XXXX: ABCDEFGH1234/);
  assert.match(unknown.result.reply, /carrier's website/);

  // A tracking number pasted from the shipping email finds its order.
  const byTracking = await prepareOrderReply({ text: '1Z999AA10123456785', state: {} });
  assert.match(byTracking.result.reply, /Tracking for order 12345678/);
  const missingTracking = await prepareOrderReply({ text: '9400100000000000000999', state: {} });
  assert.match(missingTracking.result.reply, /couldn't find tracking number \*\*9400100000000000000999\*\*/);
});

test('right after an order reply, apologetic corrections and lone numbers continue the order conversation', async () => {
  await loadFeed();
  const shown = await prepareOrderReply({ text: 'order #12345678', state: {} });
  assert.equal(shown.state.order.recent, 3);
  // The phrasings from the reported chat, none of which name an order explicitly.
  for (const text of ['i am very sorry its - 1Z999AA10123456785', 'tracking ids is this - 1Z999AA10123456785', 'sorry, actually it is 4321']) {
    const turn = await prepareOrderReply({ text, state: shown.state });
    assert.equal(turn.result?.backendWorkflow, 'order_status', text);
  }
  const wrong = await prepareOrderReply({ text: "that's not my order", state: shown.state });
  assert.equal(wrong.result.reply, customerMessages.orderNumberCorrection);
  assert.equal(wrong.state.order.awaiting, true);

  // Model numbers, phone numbers, dates and ordinary replies are not orders, and the context fades.
  let state = shown.state;
  for (const text of ['CZ230ER', 'call me at 929-365-0130', 'I ordered on 10/09/2025']) {
    const turn = await prepareOrderReply({ text, state });
    assert.equal(turn.result, null, text);
    state = turn.state;
  }
  assert.equal(state.order.recent, 0);
  assert.equal(await prepareOrderReply({ text: '4321', state }), null);
});

test('a generated request for the order number makes the next bare number a lookup', async () => {
  await loadFeed();
  const asked = noteOrderNumberRequest({}, { status: 'clarify', reply: 'Happy to help! What is your order number? (It is in your confirmation email.)' });
  assert.equal(asked.order.awaiting, true);
  assert.equal(noteOrderNumberRequest({}, { reply: 'Here is how to clean the filter.' }).order, undefined);
  assert.equal(noteOrderNumberRequest({}, { backendWorkflow: 'order_status', reply: 'What is your order number?' }).order, undefined);
  const found = await prepareOrderReply({ text: '4321', state: asked });
  assert.match(found.result.reply, /Tracking for order 4321/);
  assert.match(found.result.trackingLinks[0].uri, /^https:\/\/tools\.usps\.com\//);
});

test('an unknown number gets one retry, then our support team; refusals and topic changes are respected', async () => {
  await loadFeed();
  let turn = await prepareOrderReply({ text: 'where is my order 11112222', state: {} });
  assert.equal(turn.result.offerAgent, true);
  assert.match(turn.result.reply, /couldn't find tracking for order \*\*11112222\*\*/);
  assert.match(turn.result.reply, /send it here/);
  assert.equal(turn.state.order.awaiting, true);
  turn = await prepareOrderReply({ text: '33334444', state: turn.state });
  assert.equal(turn.result.offerAgent, true);
  assert.doesNotMatch(turn.result.reply, /send it here/);
  assert.equal(turn.state.order.awaiting, false);

  const asked = await prepareOrderReply({ text: 'where is my order', state: {} });
  const declined = await prepareOrderReply({ text: "I don't have it", state: asked.state });
  assert.equal(declined.result.reply, customerMessages.orderNumberUnavailable);
  assert.equal(declined.result.offerAgent, true);

  const movedOn = await prepareOrderReply({ text: 'how do I clean the filter?', state: asked.state });
  assert.equal(movedOn.result, null);
  assert.equal(movedOn.state.order.awaiting, false);

  const second = await prepareOrderReply({ text: 'where is my order??', state: asked.state });
  assert.equal(second.result.reply, customerMessages.orderNumberRetry);
  const third = await prepareOrderReply({ text: 'where is my order', state: second.state });
  assert.equal(third.result.offerAgent, true);
});

test('lookups are limited per chat, outages offer our team, and a bad refresh keeps the last good feed', async () => {
  await loadFeed();
  const limited = await prepareOrderReply({ text: 'order #12345678', state: { order: { lookups: 5 } } });
  assert.equal(limited.result.reply, customerMessages.orderLookupLimit);
  assert.equal(limited.result.offerAgent, true);

  const outage = await prepareOrderReply({ text: 'order #12345678', state: {} }, { lookup: async () => ({ status: 'unavailable' }) });
  assert.equal(outage.result.reply, customerMessages.orderLookupUnavailable);
  assert.equal(outage.result.offerAgent, true);

  await assert.rejects(refreshOrderFeed({ fetchFeed: async () => '<html>Login</html>' }));
  assert.equal((await lookupOrder(['12345678'])).status, 'found');

  delete process.env.ORDER_FEED_URL;
  assert.equal(await prepareOrderReply({ text: 'where is my order', state: {} }), null);
});

test('only exact carrier tracking pages become buttons, and order progress is kept in the case state', () => {
  const payload = buildTextMessage({ text: 'Tracking', trackingLinks: [
    { text: 'Track UPS …6784', uri: 'https://www.ups.com/track?tracknum=1Z999AA10123456784' },
    { text: 'Fake', uri: 'https://evil.example/track?tracknum=1Z999AA10123456784' }
  ] });
  assert.deepEqual(payload.content.actions, [{ type: 'link', text: 'Track UPS …6784', uri: 'https://www.ups.com/track?tracknum=1Z999AA10123456784' }]);

  const state = normalizeConversationState({ order: { awaiting: true, recent: 9, asks: 1, lookups: 99 } });
  assert.deepEqual(state.order, { awaiting: true, recent: 3, asks: 1, lookups: 50, notFound: 0 });
  const next = updateConversationState(state, 'New question about fans', { topicChanged: true, filters: {} }, { status: 'answered', reply: 'Fan answer.' });
  assert.equal(next.order.lookups, 50);
});
