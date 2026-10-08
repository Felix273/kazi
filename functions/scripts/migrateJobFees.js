'use strict';

// One-off: set fee fields on open jobs to match salaryKES. Emulator only; dry-run unless --apply.
// Usage: FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node scripts/migrateJobFees.js [--apply]

const admin = require('firebase-admin');
const { computeFees } = require('../feeConfig');

const FEE_FIELDS = ['employerPaysKES', 'workerEarnsKES', 'platformFeeKES'];
const TOLERANCE = 0.01;

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.error('Refusing to run: FIRESTORE_EMULATOR_HOST is not set (emulator only).');
    process.exit(1);
  }
  const apply = process.argv.includes('--apply');
  admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-kazi-e2e' });
  const db = admin.firestore();

  const snapshot = await db.collection('jobs').where('status', '==', 'open').get();
  const fixes = [];
  const skipped = [];
  for (const doc of snapshot.docs) {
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

  console.log(`${apply ? 'APPLY' : 'DRY RUN'}: ${snapshot.size} open jobs, ${fixes.length} to fix, ${skipped.length} skipped (invalid salary).`);
  for (const fix of fixes) {
    const change = fix.mismatched
      .map((field) => `${field}: ${fix.job[field]} -> ${fix.expected[field]}`)
      .join(', ');
    console.log(`  ${fix.id} (salary ${fix.job.salaryKES}): ${change}`);
  }
  for (const id of skipped) console.log(`  ${id}: skipped, invalid salaryKES`);

  if (!apply) {
    console.log('No writes made. Re-run with --apply to update.');
    return;
  }
  for (let i = 0; i < fixes.length; i += 400) {
    const batch = db.batch();
    for (const fix of fixes.slice(i, i + 400)) batch.update(fix.ref, fix.expected);
    await batch.commit();
  }
  console.log(`Updated ${fixes.length} jobs.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
