'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');

function logCalls() {
  return [...source.matchAll(/(?:functions\.logger|logger|console)\.(?:error|warn|info|log|debug)\(([\s\S]*?)\);/g)].map((m) => m[0]);
}

test('there are log calls to check', () => {
  assert.ok(logCalls().length > 0);
});

test('log calls never pass a raw error object, only safeError()', () => {
  for (const call of logCalls()) {
    if (/\berror\b/.test(call)) {
      assert.match(call, /safeError\(/, `raw error in: ${call.replace(/\s+/g, ' ')}`);
    }
  }
});

test('log calls never reference callback urls, tokens or secrets', () => {
  for (const call of logCalls()) {
    assert.doesNotMatch(call, /CallBackURL|ResultURL|QueueTimeOutURL|callbackToken|buildCallbackUrl|secureCallbackUrl|\.value\(\)|req\.url|req\.originalUrl|req\.query/, call.replace(/\s+/g, ' '));
  }
});

test('failure reasons stored from errors are redacted', () => {
  assert.doesNotMatch(source, /failureReason: error\.message/);
  assert.doesNotMatch(source, /error\.response\?\.data\?\.errorMessage \|\| error\.message(?!\))/);
});
