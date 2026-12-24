'use strict';

// Deletes the employerPhone field that older app versions saved on public jobs.
// Counts the affected jobs by default; pass --apply to change them.

const admin = require('firebase-admin');

async function main() {
  const apply = process.argv.includes('--apply');
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) throw new Error('Set GOOGLE_CLOUD_PROJECT first.');
  admin.initializeApp({ projectId: project });
  const db = admin.firestore();

  // Ordering by a field returns only the documents that have it.
  const jobs = db.collection('jobs').orderBy('employerPhone');
  const total = (await jobs.count().get()).data().count;
  console.log(`${project}: ${total} job(s) contain employerPhone.`);
  if (!apply) {
    console.log('Nothing changed. Pass --apply to remove the field.');
    return;
  }

  let removed = 0;
  for (;;) {
    const page = await jobs.limit(400).get();
    if (page.empty) break;
    const batch = db.batch();
    for (const job of page.docs) {
      batch.update(job.ref, { employerPhone: admin.firestore.FieldValue.delete() });
    }
    await batch.commit();
    removed += page.size;
  }
  console.log(`Removed employerPhone from ${removed} job(s).`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
