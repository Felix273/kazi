'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { resolveTarget, STAGING_ALLOWLIST } = require('../scripts/backendGuard');

const refusal = /REFUSING TO RUN/;

test('refuses a real project id without the emulator host', () => {
  assert.throws(() => resolveTarget({ GCLOUD_PROJECT: 'kazi-e81ea' }), refusal);
  assert.throws(() => resolveTarget({ GCLOUD_PROJECT: 'some-other-project' }), refusal);
});

test('refuses when no project id and no default is available', () => {
  assert.throws(() => resolveTarget({}), refusal);
});

test('allows demo- projects and the emulator host', () => {
  assert.deepEqual(resolveTarget({ GCLOUD_PROJECT: 'demo-x' }), { mode: 'emulator', projectId: 'demo-x' });
  assert.equal(resolveTarget({ GCLOUD_PROJECT: 'kazi-e81ea', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8181' }).mode, 'emulator');
  assert.equal(resolveTarget({}, { defaultProject: 'demo-kazi-e2e' }).projectId, 'demo-kazi-e2e');
});

test('staging needs STAGING=true, an explicit allowlisted project, and no emulator host', () => {
  assert.deepEqual(resolveTarget({ STAGING: 'true', GCLOUD_PROJECT: 'kazi-staging' }, { allowStaging: true }), {
    mode: 'staging',
    projectId: 'kazi-staging',
  });
  assert.ok(STAGING_ALLOWLIST.includes('kazi-staging'));
  assert.ok(!STAGING_ALLOWLIST.includes('kazi-e81ea'));

  assert.throws(() => resolveTarget({ STAGING: 'true', GCLOUD_PROJECT: 'kazi-e81ea' }, { allowStaging: true }), refusal);
  assert.throws(() => resolveTarget({ STAGING: 'true' }, { allowStaging: true, defaultProject: 'demo-kazi-e2e' }), refusal);
  assert.throws(() => resolveTarget({ STAGING: 'true', GCLOUD_PROJECT: 'demo-x' }, { allowStaging: true }), refusal);
  assert.throws(
    () => resolveTarget({ STAGING: 'true', GCLOUD_PROJECT: 'kazi-staging', FIRESTORE_EMULATOR_HOST: 'h:1' }, { allowStaging: true }),
    refusal,
  );
});

test('staging is rejected by scripts that are emulator-only', () => {
  assert.throws(() => resolveTarget({ STAGING: 'true', GCLOUD_PROJECT: 'kazi-staging' }), refusal);
});

test('other STAGING values do not enable staging', () => {
  assert.throws(() => resolveTarget({ STAGING: '1', GCLOUD_PROJECT: 'kazi-staging' }, { allowStaging: true }), refusal);
});

const root = path.join(__dirname, '..');
function runScript(file, env) {
  const clean = { PATH: process.env.PATH, HOME: process.env.HOME, ...env };
  return spawnSync(process.execPath, [path.join(root, file)], { env: clean, encoding: 'utf8', timeout: 20000 });
}

test('migrateJobFees.js refuses to start against a real project', () => {
  const result = runScript('scripts/migrateJobFees.js', { GCLOUD_PROJECT: 'kazi-e81ea' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
});

test('migrateJobFees.js refuses staging without a service-account key file', () => {
  const result = runScript('scripts/migrateJobFees.js', { STAGING: 'true', GCLOUD_PROJECT: 'kazi-staging' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
  assert.match(result.stderr, /GOOGLE_APPLICATION_CREDENTIALS/);
});

test('e2e.mjs refuses to start against a real project', () => {
  const result = runScript('e2e/e2e.mjs', { GCLOUD_PROJECT: 'kazi-e81ea' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
});

test('e2e.mjs refuses STAGING=true for a project that is not allowlisted', () => {
  const result = runScript('e2e/e2e.mjs', { STAGING: 'true', GCLOUD_PROJECT: 'kazi-e81ea' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
});

test('e2e.mjs refuses STAGING=true without an explicit project id', () => {
  const result = runScript('e2e/e2e.mjs', { STAGING: 'true' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
});

test('e2e.mjs on staging refuses to run without test credentials (before any network call)', () => {
  const result = runScript('e2e/e2e.mjs', { STAGING: 'true', GCLOUD_PROJECT: 'kazi-staging' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /STAGING_WEB_API_KEY|GOOGLE_APPLICATION_CREDENTIALS/);
});
