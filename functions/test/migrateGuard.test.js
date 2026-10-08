'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { assertApplyAllowed, assertReadOnlyCredentials, assertServiceAccountKey } = require('../scripts/backendGuard');
const { planFixes, applyFixes, run } = require('../scripts/migrateJobFees');

const refusal = /REFUSING TO RUN/;
const stagingEnv = { STAGING: 'true', GCLOUD_PROJECT: 'kazi-staging' };

test('--apply is refused against staging and allowed against the emulator', () => {
  assert.throws(() => assertApplyAllowed({ mode: 'staging', projectId: 'kazi-staging' }, true), refusal);
  assert.doesNotThrow(() => assertApplyAllowed({ mode: 'staging', projectId: 'kazi-staging' }, false));
  assert.doesNotThrow(() => assertApplyAllowed({ mode: 'emulator', projectId: 'demo-x' }, true));
});

test('the CLI refuses --apply for staging before touching credentials or the network', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/migrateJobFees.js'), '--apply'], {
    env: { PATH: process.env.PATH, ...stagingEnv },
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
  assert.match(result.stderr, /--apply/);
});

test('staging dry run needs a service-account key file', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/migrateJobFees.js')], {
    env: { PATH: process.env.PATH, ...stagingEnv },
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, refusal);
  assert.match(result.stderr, /GOOGLE_APPLICATION_CREDENTIALS/);
});

test('a key file that is not a service account is refused', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kazi-key-')), 'user.json');
  fs.writeFileSync(file, JSON.stringify({ type: 'authorized_user' }));
  assert.throws(() => assertServiceAccountKey(file), refusal);
  assert.throws(() => assertServiceAccountKey('/nonexistent/key.json'), refusal);
  fs.writeFileSync(file, JSON.stringify({ type: 'service_account', client_email: 'viewer@kazi-staging.iam.gserviceaccount.com' }));
  assert.equal(assertServiceAccountKey(file), 'viewer@kazi-staging.iam.gserviceaccount.com');
});

const READ = ['datastore.entities.get', 'datastore.entities.list'];
const WRITE = ['datastore.entities.create', 'datastore.entities.update', 'datastore.entities.delete'];

test('read-only credentials: viewer permissions pass', async () => {
  const asked = [];
  await assertReadOnlyCredentials({
    projectId: 'kazi-staging',
    testPermissions: async (permissions) => {
      asked.push(...permissions);
      return permissions.filter((permission) => READ.includes(permission));
    },
  });
  for (const permission of [...READ, ...WRITE]) assert.ok(asked.includes(permission), `${permission} was not checked`);
});

test('read-only credentials: any write permission is refused', async () => {
  for (const granted of [['datastore.entities.update'], ['datastore.entities.create'], ['datastore.entities.delete']]) {
    await assert.rejects(
      assertReadOnlyCredentials({
        projectId: 'kazi-staging',
        testPermissions: async () => [...READ, ...granted],
      }),
      refusal,
    );
  }
});

test('read-only credentials: missing read access or a failed check is refused', async () => {
  await assert.rejects(
    assertReadOnlyCredentials({ projectId: 'kazi-staging', testPermissions: async () => [] }),
    refusal,
  );
  await assert.rejects(
    assertReadOnlyCredentials({
      projectId: 'kazi-staging',
      testPermissions: async () => {
        throw new Error('network down');
      },
    }),
    refusal,
  );
});

// A db whose every write entry point is recorded.
function recordingDb(jobs) {
  const writes = [];
  const record = (name) => (...args) => {
    writes.push(name);
    return recordingBatch();
  };
  const recordingBatch = () => ({ update: record('batch.update'), set: record('batch.set'), delete: record('batch.delete'), commit: async () => writes.push('batch.commit') });
  const docs = jobs.map((job) => ({
    id: job.id,
    ref: { update: record('ref.update'), set: record('ref.set'), delete: record('ref.delete') },
    data: () => job,
  }));
  return {
    writes,
    batch: () => recordingBatch(),
    runTransaction: record('runTransaction'),
    collection: () => ({
      where: () => ({ get: async () => ({ size: docs.length, docs }) }),
      doc: () => ({ set: record('doc.set'), update: record('doc.update'), delete: record('doc.delete') }),
      add: record('collection.add'),
    }),
  };
}

const badJob = { id: 'j1', salaryKES: 1000, employerPaysKES: 1, workerEarnsKES: 99999, platformFeeKES: 0 };
const goodJob = { id: 'j2', salaryKES: 1000, employerPaysKES: 1100, workerEarnsKES: 950, platformFeeKES: 150 };

test('planFixes finds mismatches and skips invalid salaries without a database', () => {
  const docs = [badJob, goodJob, { id: 'j3', salaryKES: 0 }].map((job) => ({ id: job.id, ref: {}, data: () => job }));
  const { fixes, skipped } = planFixes(docs);
  assert.deepEqual(fixes.map((fix) => fix.id), ['j1']);
  assert.deepEqual(skipped, ['j3']);
  assert.equal(fixes[0].expected.employerPaysKES, 1100);
});

test('dry run never constructs a write call, even when fixes are needed', async () => {
  const db = recordingDb([badJob, goodJob]);
  const lines = [];
  await run({
    argv: [],
    env: { GCLOUD_PROJECT: 'demo-x' },
    db,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(db.writes, [], `writes were attempted: ${db.writes.join(', ')}`);
  assert.ok(lines.some((line) => /DRY RUN/.test(line) && /1 to fix/.test(line)));
  assert.ok(lines.some((line) => /No writes made/.test(line)));
});

test('apply on the emulator writes only the mismatching job', async () => {
  const db = recordingDb([badJob, goodJob]);
  await run({ argv: ['--apply'], env: { GCLOUD_PROJECT: 'demo-x' }, db, log: () => {} });
  assert.deepEqual(db.writes, ['batch.update', 'batch.commit']);
});

test('run refuses --apply for staging and never reaches the database', async () => {
  const db = recordingDb([badJob]);
  await assert.rejects(run({ argv: ['--apply'], env: stagingEnv, db, log: () => {} }), refusal);
  assert.deepEqual(db.writes, []);
});

test('a staging dry run checks credentials first and reads through a read-only path', async () => {
  const db = recordingDb([badJob]);
  const calls = [];
  await run({
    argv: [],
    env: { ...stagingEnv, GOOGLE_APPLICATION_CREDENTIALS: '/ignored/by/stub' },
    db,
    checkCredentials: async (info) => calls.push(info),
    log: () => {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].projectId, 'kazi-staging');
  assert.deepEqual(db.writes, []);
});

test('a staging dry run stops when the credential check refuses', async () => {
  const db = recordingDb([badJob]);
  await assert.rejects(
    run({
      argv: [],
      env: { ...stagingEnv, GOOGLE_APPLICATION_CREDENTIALS: '/ignored/by/stub' },
      db,
      checkCredentials: async () => {
        throw new Error('REFUSING TO RUN: write permission');
      },
      log: () => {},
    }),
    refusal,
  );
  assert.deepEqual(db.writes, []);
});

test('applyFixes is the only function that writes', () => {
  const source = fs.readFileSync(path.join(__dirname, '../scripts/migrateJobFees.js'), 'utf8');
  const withoutApply = source.replace(/async function applyFixes[\s\S]*?\n}\n/, '');
  assert.doesNotMatch(withoutApply, /\.(update|set|delete|commit|create)\(/);
  assert.doesNotMatch(withoutApply, /\.batch\(|runTransaction/);
  assert.equal(typeof applyFixes, 'function');
});
