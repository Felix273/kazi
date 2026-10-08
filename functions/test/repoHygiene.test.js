'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.join(__dirname, '../..');
const hookSource = path.join(repoRoot, '.githooks/pre-commit');
const gitignoreSource = path.join(repoRoot, '.gitignore');

function git(cwd, args, env = {}) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

// A throwaway repo that uses the real hook through core.hooksPath.
function tempRepo(extraPath = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazi-hook-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 't@example.test']);
  git(dir, ['config', 'user.name', 'T']);
  fs.mkdirSync(path.join(dir, '.githooks'));
  fs.copyFileSync(hookSource, path.join(dir, '.githooks/pre-commit'));
  fs.chmodSync(path.join(dir, '.githooks/pre-commit'), 0o755);
  git(dir, ['config', 'core.hooksPath', '.githooks']);
  return { dir, env: { PATH: `${extraPath}${extraPath ? ':' : ''}${process.env.PATH}` } };
}

function commitFile(repo, file, content) {
  const full = path.join(repo.dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  git(repo.dir, ['add', '-f', file]);
  return git(repo.dir, ['commit', '-q', '-m', 'test'], repo.env);
}

// A directory containing a fake gitleaks that exits with the given code.
function fakeGitleaks(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazi-gl-'));
  fs.writeFileSync(path.join(dir, 'gitleaks'), `#!/bin/sh\necho "gitleaks ran: $*" >&2\nexit ${code}\n`);
  fs.chmodSync(path.join(dir, 'gitleaks'), 0o755);
  return dir;
}

const BLOCKED = ['.env', '.env.local', 'functions/.env.kazi-staging', 'admin-dashboard/.env.staging', 'functions/.secret.local'];
const ALLOWED = ['.env.example', 'functions/.env.example', 'admin-dashboard/.env.staging.example', 'functions/env.staging.template', 'lib/main.dart'];

for (const file of BLOCKED) {
  test(`the hook blocks ${file}`, () => {
    const repo = tempRepo();
    const result = commitFile(repo, file, 'KEY=not-a-real-value\n');
    assert.notEqual(result.status, 0, 'commit should have been rejected');
    assert.match(result.stderr, /blocked/i);
    assert.ok(result.stderr.includes(file), 'names the file');
    assert.ok(!result.stderr.includes('not-a-real-value'), 'never prints contents');
  });
}

for (const file of ALLOWED) {
  test(`the hook allows ${file}`, () => {
    const repo = tempRepo();
    const result = commitFile(repo, file, 'KEY=\n');
    assert.equal(result.status, 0, result.stderr);
  });
}

test('the hook blocks a service-account key even under an innocent name', () => {
  const repo = tempRepo();
  const key = JSON.stringify({ type: 'service_account', project_id: 'p', private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', client_email: 'a@p.iam.gserviceaccount.com' });
  const result = commitFile(repo, 'config/notes.json', key);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /service-account/i);
  assert.ok(!result.stderr.includes('abc'), 'never prints key material');
});

test('the hook allows ordinary json files', () => {
  const repo = tempRepo();
  assert.equal(commitFile(repo, 'config/app.json', '{"name":"kazi"}').status, 0);
});

test('with gitleaks installed, a finding blocks the commit and a clean scan lets it through', () => {
  const blocking = tempRepo(fakeGitleaks(1));
  const blocked = commitFile(blocking, 'lib/a.dart', 'void main() {}\n');
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /gitleaks ran/);
  assert.match(blocked.stderr, /secret scan/i);

  const passing = tempRepo(fakeGitleaks(0));
  const passed = commitFile(passing, 'lib/a.dart', 'void main() {}\n');
  assert.equal(passed.status, 0, passed.stderr);
});

test('without gitleaks the hook still passes clean commits and says the scan was skipped', () => {
  const repo = tempRepo();
  const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), 'kazi-nopath-'));
  for (const tool of ['git', 'sh', 'grep', 'sed', 'cat', 'head', 'dirname', 'tr', 'awk', 'cut', 'sort', 'uniq', 'wc', 'env', 'basename', 'mkdir']) {
    const found = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim();
    if (found) fs.symlinkSync(found, path.join(emptyPath, tool));
  }
  const result = commitFile({ dir: repo.dir, env: { PATH: emptyPath } }, 'lib/a.dart', 'void main() {}\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /gitleaks not installed/i);
});

// ---- .gitignore ----
function ignored(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazi-ignore-'));
  git(dir, ['init', '-q']);
  fs.copyFileSync(gitignoreSource, path.join(dir, '.gitignore'));
  return git(dir, ['check-ignore', '--no-index', '-q', file]).status === 0;
}

for (const file of [
  '.env',
  '.env.local',
  'functions/.env.kazi-staging',
  'admin-dashboard/.env.staging',
  'functions/.secret.local',
  'keys/kazi-staging-sa.json',
  'kazi-staging-firebase-adminsdk-abc12-0123456789.json',
  'secrets/staging-service-account.json',
  'android/app/google-services.staging.json',
  'ios/Runner/GoogleService-Info.staging.plist',
  'certs/SandboxCertificate.p12',
  'certs/private.pem',
]) {
  test(`.gitignore ignores ${file}`, () => assert.equal(ignored(file), true));
}

for (const file of ['.env.example', 'functions/.env.example', 'admin-dashboard/.env.staging.example', 'functions/env.staging.template', 'android/app/google-services.json', 'lib/firebase_options_staging.dart']) {
  test(`.gitignore does not ignore ${file}`, () => assert.equal(ignored(file), false));
}
