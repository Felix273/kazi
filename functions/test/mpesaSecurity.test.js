'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  secretsEqual,
  withCallbackToken,
  extractStkResult,
  extractB2cResult,
  confirmWithDaraja,
} = require('../mpesaSecurity');

test('secretsEqual accepts only an identical, non-empty secret', () => {
  assert.equal(secretsEqual('abc123', 'abc123'), true);
  assert.equal(secretsEqual('abc124', 'abc123'), false);
  assert.equal(secretsEqual('abc', 'abc123'), false);
  assert.equal(secretsEqual('', 'abc123'), false);
  assert.equal(secretsEqual(undefined, 'abc123'), false);
  assert.equal(secretsEqual(['abc123'], 'abc123'), false);
});

test('secretsEqual fails closed when no secret is configured', () => {
  assert.equal(secretsEqual('', ''), false);
  assert.equal(secretsEqual(undefined, undefined), false);
  assert.equal(secretsEqual('anything', ''), false);
});

test('withCallbackToken appends the token as a query parameter', () => {
  assert.equal(withCallbackToken('https://x.test/cb', 'a b'), 'https://x.test/cb?token=a%20b');
  assert.equal(withCallbackToken('https://x.test/cb?v=1', 's'), 'https://x.test/cb?v=1&token=s');
});

test('extractStkResult reads ids, code, amount and receipt', () => {
  const parsed = extractStkResult({
    Body: {
      stkCallback: {
        MerchantRequestID: 'm1',
        CheckoutRequestID: 'c1',
        ResultCode: 0,
        ResultDesc: 'ok',
        CallbackMetadata: {
          Item: [
            { Name: 'Amount', Value: 1100 },
            { Name: 'MpesaReceiptNumber', Value: 'R1' },
          ],
        },
      },
    },
  });
  assert.deepEqual(parsed, {
    checkoutRequestId: 'c1',
    merchantRequestId: 'm1',
    resultCode: 0,
    resultDesc: 'ok',
    amount: 1100,
    receipt: 'R1',
  });
});

test('extractStkResult returns null without a CheckoutRequestID', () => {
  assert.equal(extractStkResult({}), null);
  assert.equal(extractStkResult({ Body: { stkCallback: {} } }), null);
});

test('extractStkResult leaves amount null when metadata is missing', () => {
  const parsed = extractStkResult({ Body: { stkCallback: { CheckoutRequestID: 'c', ResultCode: 1032 } } });
  assert.equal(parsed.amount, null);
  assert.equal(parsed.resultCode, 1032);
});

test('extractB2cResult reads both conversation ids', () => {
  const parsed = extractB2cResult({
    Result: { ConversationID: 'AG_1', OriginatorConversationID: 'o-1', ResultCode: 0, ResultDesc: 'done' },
  });
  assert.deepEqual(parsed, {
    conversationId: 'AG_1',
    originatorConversationId: 'o-1',
    resultCode: 0,
    resultDesc: 'done',
  });
  assert.equal(extractB2cResult({ Result: {} }), null);
  assert.equal(extractB2cResult({}), null);
});

test('confirmWithDaraja is a stub in mock mode and a no-op when the flag is off', async () => {
  assert.deepEqual(await confirmWithDaraja({ enabled: false, mock: false }), { confirmed: true, skipped: true });
  assert.deepEqual(await confirmWithDaraja({ enabled: true, mock: true }), { confirmed: true, stubbed: true });
});

test('confirmWithDaraja fails closed when enabled for real payments (not implemented)', async () => {
  const result = await confirmWithDaraja({ enabled: true, mock: false, checkoutRequestId: 'c1' });
  assert.equal(result.confirmed, false);
  assert.equal(result.reason, 'status_query_not_implemented');
});
