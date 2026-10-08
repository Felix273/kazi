'use strict';

const crypto = require('crypto');

// Daraja assumptions (verify against the Daraja docs before going live):
//  - STK callbacks arrive as { Body: { stkCallback: { MerchantRequestID, CheckoutRequestID, ResultCode,
//    ResultDesc, CallbackMetadata: { Item: [{ Name, Value }] } } } } with Name 'Amount' and
//    'MpesaReceiptNumber' present on success.
//  - B2C results arrive as { Result: { ResultCode, ResultDesc, ConversationID, OriginatorConversationID } }.
//  - Daraja posts to the per-request callback URL exactly as given, so the ref and token query are preserved.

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

// Per-request token: HMAC-SHA256(secret, `${kind}:${ref}`), where ref is a record id we create before calling Daraja.
function callbackToken(secret, kind, ref) {
  return crypto.createHmac('sha256', String(secret ?? '')).update(`${kind}:${ref}`).digest('hex');
}

function verifyCallbackToken(token, secret, kind, ref) {
  if (typeof secret !== 'string' || !secret) return false;
  if (typeof ref !== 'string' || !ref) return false;
  return secretsEqual(token, callbackToken(secret, kind, ref));
}

function buildCallbackUrl(url, secret, kind, ref) {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}ref=${encodeURIComponent(ref)}&token=${callbackToken(secret, kind, ref)}`;
}

// Removes query strings, token parameters and bearer values from text destined for logs or stored reasons.
function redactSecrets(text) {
  return String(text ?? '')
    .replace(/(https?:\/\/[^\s"'?#]+)\?[^\s"'#]*/gi, '$1?[redacted]')
    .replace(/\b(token|ref|key|secret|password)=[^&\s"']+/gi, '$1=[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
}

// Loggable view of an error: never the request config (callback URLs, auth headers) or raw response bodies.
function safeError(error) {
  const data = error?.response?.data;
  const pick = (value) => (typeof value === 'string' || typeof value === 'number' ? redactSecrets(value) : null);
  return {
    name: typeof error?.name === 'string' ? error.name : 'Error',
    message: redactSecrets(error?.message ?? (typeof error === 'string' ? error : '')),
    code: pick(error?.code),
    status: typeof error?.response?.status === 'number' ? error.response.status : null,
    darajaCode: pick(data?.errorCode ?? data?.ResponseCode ?? data?.ResultCode),
  };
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

module.exports = {
  secretsEqual,
  callbackToken,
  verifyCallbackToken,
  buildCallbackUrl,
  redactSecrets,
  safeError,
  extractStkResult,
  extractB2cResult,
  confirmWithDaraja,
};
