'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  secretsEqual,
  callbackToken,
  verifyCallbackToken,
  buildCallbackUrl,
  safeError,
  redactSecrets,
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

test('callbackToken is a deterministic HMAC bound to secret, kind and ref', () => {
  const token = callbackToken('s3cret', 'stk', 'tx1');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(callbackToken('s3cret', 'stk', 'tx1'), token);
  assert.notEqual(callbackToken('s3cret', 'stk', 'tx2'), token);
  assert.notEqual(callbackToken('s3cret', 'b2c', 'tx1'), token);
  assert.notEqual(callbackToken('other', 'stk', 'tx1'), token);
  assert.ok(!token.includes('s3cret'));
});

test('verifyCallbackToken accepts only the token for that exact request', () => {
  const token = callbackToken('s3cret', 'stk', 'tx1');
  assert.equal(verifyCallbackToken(token, 's3cret', 'stk', 'tx1'), true);
  assert.equal(verifyCallbackToken(token, 's3cret', 'stk', 'tx2'), false);
  assert.equal(verifyCallbackToken(token, 's3cret', 'b2c', 'tx1'), false);
  assert.equal(verifyCallbackToken(token, 'other', 'stk', 'tx1'), false);
  assert.equal(verifyCallbackToken('s3cret', 's3cret', 'stk', 'tx1'), false);
  assert.equal(verifyCallbackToken(undefined, 's3cret', 'stk', 'tx1'), false);
  assert.equal(verifyCallbackToken(token, 's3cret', 'stk', ''), false);
});

test('verifyCallbackToken fails closed without a configured secret', () => {
  assert.equal(verifyCallbackToken(callbackToken('', 'stk', 'tx1'), '', 'stk', 'tx1'), false);
  assert.equal(verifyCallbackToken(callbackToken(undefined, 'stk', 'tx1'), undefined, 'stk', 'tx1'), false);
});

test('buildCallbackUrl carries the ref and its token, never the secret', () => {
  const url = buildCallbackUrl('https://x.test/cb', 's3cret', 'stk', 'tx 1');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('ref'), 'tx 1');
  assert.equal(parsed.searchParams.get('token'), callbackToken('s3cret', 'stk', 'tx 1'));
  assert.ok(!url.includes('s3cret'));
  assert.equal(new URL(buildCallbackUrl('https://x.test/cb?v=1', 's', 'b2c', 'p1')).searchParams.get('v'), '1');
});

test('redactSecrets strips query strings, tokens and bearer values', () => {
  const text = 'POST https://x.test/cb?ref=tx1&token=abcdef failed; Authorization: Bearer ya29.xyz token=zzz';
  const clean = redactSecrets(text);
  assert.ok(!clean.includes('abcdef'));
  assert.ok(!clean.includes('ya29.xyz'));
  assert.ok(!clean.includes('zzz'));
  assert.ok(!clean.includes('ref=tx1'));
  assert.match(clean, /https:\/\/x\.test\/cb\?\[redacted\]/);
});

test('safeError never exposes the request config, callback URLs or tokens', () => {
  const error = Object.assign(new Error('Request failed with status code 400 for https://x.test/cb?ref=a&token=SECRETTOKEN'), {
    code: 'ERR_BAD_REQUEST',
    config: { url: 'https://api.test/pay', data: JSON.stringify({ CallBackURL: 'https://x.test/cb?ref=a&token=SECRETTOKEN', Password: 'PWHASH' }), headers: { Authorization: 'Bearer BEARERVALUE' } },
    response: { status: 400, data: { errorCode: '400.002', errorMessage: 'Bad Request', requestId: 'r1', echoed: 'https://x.test/cb?token=SECRETTOKEN' } },
  });
  const serialised = JSON.stringify(safeError(error));
  for (const leaked of ['SECRETTOKEN', 'PWHASH', 'BEARERVALUE', 'CallBackURL']) {
    assert.ok(!serialised.includes(leaked), `${leaked} leaked`);
  }
  const safe = safeError(error);
  assert.equal(safe.status, 400);
  assert.equal(safe.code, 'ERR_BAD_REQUEST');
  assert.equal(safe.darajaCode, '400.002');
});

test('safeError copes with non-error values', () => {
  assert.deepEqual(Object.keys(safeError('boom')).sort(), ['code', 'darajaCode', 'message', 'name', 'status']);
  assert.equal(safeError(undefined).message, '');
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
