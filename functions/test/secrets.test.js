'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

const SECRETS = [
  'MPESA_CALLBACK_SECRET',
  'MPESA_CONSUMER_KEY',
  'MPESA_CONSUMER_SECRET',
  'MPESA_PASSKEY',
  'MPESA_B2C_INITIATOR',
  'MPESA_B2C_SECURITY_CREDENTIAL',
  'SMTP_USER',
  'SMTP_PASSWORD',
];

function exportLine(name) {
  const match = source.match(new RegExp(`exports\\.${name} = ([^(]+)\\(`));
  assert.ok(match, `export ${name} not found`);
  return match[1].trim();
}

test('every credential is declared with defineSecret', () => {
  for (const name of SECRETS) {
    assert.match(source, new RegExp(`defineSecret\\('${name}'\\)`), `${name} is not a defined secret`);
  }
});

test('credentials are never read straight from process.env', () => {
  for (const name of SECRETS) {
    assert.doesNotMatch(source, new RegExp(`process\\.env\\.${name}\\b`), `${name} is read from process.env`);
    assert.doesNotMatch(source, new RegExp(`process\\.env\\[['"]${name}['"]\\]`), `${name} is read from process.env`);
  }
});

test('functions that use credentials are bound to the right secrets', () => {
  assert.match(exportLine('initiateSTKPush'), /withDarajaSecrets\.https\.onCall/);
  assert.match(exportLine('initiateBoostPayment'), /withDarajaSecrets\.https\.onCall/);
  assert.match(exportLine('initiateB2CPayout'), /withB2cSecrets\.https\.onCall/);
  assert.match(exportLine('sendEmailOtp'), /withSmtpSecrets\.https\.onCall/);
  for (const name of ['mpesaCallback', 'mpesaB2CResult', 'mpesaB2CTimeout']) {
    assert.match(exportLine(name), /withCallbackSecret\.https\.onRequest/);
  }
});

test('secret groups contain exactly what each group needs', () => {
  const group = (name) => {
    const match = source.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`));
    assert.ok(match, `${name} not found`);
    return match[1].split(',').map((item) => item.trim()).filter(Boolean).sort();
  };
  assert.deepEqual(group('DARAJA_SECRETS'), ['MPESA_CALLBACK_SECRET', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_PASSKEY']);
  assert.deepEqual(group('B2C_SECRETS'), ['MPESA_B2C_INITIATOR', 'MPESA_B2C_SECURITY_CREDENTIAL', 'MPESA_CALLBACK_SECRET', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET']);
  assert.deepEqual(group('SMTP_SECRETS'), ['SMTP_PASSWORD', 'SMTP_USER']);
});

test('secret values are never logged or returned', () => {
  assert.doesNotMatch(source, /logger\.[a-z]+\([^)]*configValue\(/);
  assert.doesNotMatch(source, /console\.[a-z]+\([^)]*(configValue|\.value\(\))/);
});

test('.env.example and the staging template document names only (no secret entries with values)', () => {
  for (const file of ['.env.example', 'env.staging.template']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const name of SECRETS) {
      assert.doesNotMatch(text, new RegExp(`^${name}=.+$`, 'm'), `${file} sets a value for ${name}`);
    }
  }
});
