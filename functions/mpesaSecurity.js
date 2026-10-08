'use strict';

const crypto = require('crypto');

// Daraja assumptions (verify against the Daraja docs before going live):
//  - STK callbacks arrive as { Body: { stkCallback: { MerchantRequestID, CheckoutRequestID, ResultCode,
//    ResultDesc, CallbackMetadata: { Item: [{ Name, Value }] } } } } with Name 'Amount' and
//    'MpesaReceiptNumber' present on success.
//  - B2C results arrive as { Result: { ResultCode, ResultDesc, ConversationID, OriginatorConversationID } }.
//  - Daraja posts to the callback URL exactly as registered per request, so a query token is preserved.

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

// Constant-time comparison; an unset expected secret never matches.
function secretsEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!expected) return false;
  const equal = crypto.timingSafeEqual(digest(provided), digest(expected));
  return equal && provided.length > 0;
}

function withCallbackToken(url, secret) {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=${encodeURIComponent(secret)}`;
}

function extractStkResult(body) {
  const callback = body?.Body?.stkCallback;
  if (!callback?.CheckoutRequestID) return null;
  const items = callback.CallbackMetadata?.Item || [];
  const find = (name) => items.find((item) => item.Name === name)?.Value;
  const amount = find('Amount');
  return {
    checkoutRequestId: callback.CheckoutRequestID,
    merchantRequestId: callback.MerchantRequestID ?? null,
    resultCode: Number(callback.ResultCode),
    resultDesc: callback.ResultDesc ?? '',
    amount: amount === undefined ? null : Number(amount),
    receipt: find('MpesaReceiptNumber') ?? null,
  };
}

function extractB2cResult(body) {
  const result = body?.Result || body;
  if (!result?.ConversationID && !result?.OriginatorConversationID) return null;
  return {
    conversationId: result.ConversationID ?? null,
    originatorConversationId: result.OriginatorConversationID ?? null,
    resultCode: result.ResultCode === undefined ? null : Number(result.ResultCode),
    resultDesc: result.ResultDesc ?? '',
  };
}

// Optional second opinion from Daraja before money is finalised.
// TODO(daraja): call POST {base}/mpesa/stkpushquery/v1/query with BusinessShortCode, Password, Timestamp and
// CheckoutRequestID, then compare ResultCode (and amount if returned) with the callback. Untested; the flag
// stays off and, when on for real payments, this fails closed (the payment is flagged for review).
async function confirmWithDaraja({ enabled, mock }) {
  if (!enabled) return { confirmed: true, skipped: true };
  if (mock) return { confirmed: true, stubbed: true };
  return { confirmed: false, reason: 'status_query_not_implemented' };
}

module.exports = { secretsEqual, withCallbackToken, extractStkResult, extractB2cResult, confirmWithDaraja };
