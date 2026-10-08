'use strict';

// One-off: set fee fields on open jobs to match salaryKES.
//   Emulator:  FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node scripts/migrateJobFees.js [--apply]
//   Staging:   STAGING=true GCLOUD_PROJECT=kazi-staging GOOGLE_APPLICATION_CREDENTIALS=<read-only key> node scripts/migrateJobFees.js
// Writes happen only with --apply and only against the emulator; staging is a read-only dry run.

const {
  resolveTarget,
  assertApplyAllowed,
  assertServiceAccountKey,
  assertReadOnlyCredentials,
} = require('./backendGuard');
const { computeFees } = require('../feeConfig');

const FEE_FIELDS = ['employerPaysKES', 'workerEarnsKES', 'platformFeeKES'];
const TOLERANCE = 0.01;

// Pure: takes already-read documents, never touches a database.
function planFixes(docs) {
  const fixes = [];
  const skipped = [];
  for (const doc of docs) {
    const job = doc.data();
    const salary = Number(job.salaryKES);
    if (!Number.isFinite(salary) || salary <= 0) {
      skipped.push(doc.id);
      continue;
    }
    const expected = computeFees(salary);
    const mismatched = FEE_FIELDS.filter(
      (field) => !(Math.abs(Number(job[field]) - expected[field]) < TOLERANCE),
    );
    if (mismatched.length > 0) fixes.push({ ref: doc.ref, id: doc.id, job, expected, mismatched });
  }
  return { fixes, skipped };
}

// The only function that writes; run() reaches it solely when --apply is given on the emulator.
async function applyFixes(db, fixes) {
  for (let i = 0; i < fixes.length; i += 400) {
    const batch = db.batch();
    for (const fix of fixes.slice(i, i + 400)) batch.update(fix.ref, fix.expected);
    await batch.commit();
  }
}

function createDb(target) {
  const admin = require('firebase-admin');
  admin.initializeApp(
    target.mode === 'staging'
      ? { projectId: target.projectId, credential: admin.credential.applicationDefault() }
      : { projectId: target.projectId },
  );
  return admin.firestore();
}

async function defaultCheckCredentials({ projectId, env }) {
  const account = assertServiceAccountKey(env.GOOGLE_APPLICATION_CREDENTIALS);
  await assertReadOnlyCredentials({ projectId });
  return account;
}

async function run({
  argv = process.argv.slice(2),
  env = process.env,
  db = null,
  checkCredentials = defaultCheckCredentials,
  log = console.log,
} = {}) {
  const target = resolveTarget(env, { allowStaging: true });
  const apply = argv.includes('--apply');
  assertApplyAllowed(target, apply);

  if (target.mode === 'staging') {
    const account = await checkCredentials({ projectId: target.projectId, env });
    log(`staging dry run on ${target.projectId} as ${account || 'read-only service account'}`);
  }

  const database = db || createDb(target);
  const snapshot = await database.collection('jobs').where('status', '==', 'open').get();
  const { fixes, skipped } = planFixes(snapshot.docs);

  log(`${apply ? 'APPLY' : 'DRY RUN'}: ${snapshot.size} open jobs, ${fixes.length} to fix, ${skipped.length} skipped (invalid salary).`);
  for (const fix of fixes) {
    const change = fix.mismatched
      .map((field) => `${field}: ${fix.job[field]} -> ${fix.expected[field]}`)
      .join(', ');
    log(`  ${fix.id} (salary ${fix.job.salaryKES}): ${change}`);
  }
  for (const id of skipped) log(`  ${id}: skipped, invalid salaryKES`);

  if (!apply) {
    log('No writes made. Re-run with --apply to update (emulator only).');
    return;
  }
  await applyFixes(database, fixes);
  log(`Updated ${fixes.length} jobs.`);
}

if (require.main === module) {
  run().catch((error) => {
    console.error(error.code === 'BACKEND_GUARD' ? error.message : error);
    process.exit(1);
  });
}

module.exports = { planFixes, applyFixes, run };
