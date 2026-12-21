'use strict';

// One-off: create publicProfiles documents from existing users.
// Emulator apply:  FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node scripts/backfillPublicProfiles.js --apply
// Staging dry run: STAGING=true GCLOUD_PROJECT=kazi-staging GOOGLE_APPLICATION_CREDENTIALS=<key> node scripts/backfillPublicProfiles.js

const { FieldValue } = require('firebase-admin/firestore');
const {
  resolveTarget,
  assertApplyAllowed,
  assertServiceAccountKey,
  assertReadOnlyCredentials,
} = require('./backendGuard');

function publicProfileFromUser(user) {
  return {
    name: user.name || '',
    photoUrl: user.photoUrl || null,
    role: user.role || 'jobseeker',
    neighborhood: user.neighborhood || null,
    skills: Array.isArray(user.skills) ? user.skills : [],
    bio: user.bio || null,
    verificationStatus: user.verificationStatus || 'not_submitted',
    isVerified: Boolean(user.isVerified),
    averageRating: Number(user.averageRating || 0),
    ratingCount: Number(user.ratingCount || 0),
    totalJobsCompleted: Number(user.totalJobsCompleted || 0),
    isAvailable: user.isAvailable !== false,
    ...(user.createdAt ? { createdAt: user.createdAt } : {}),
  };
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

  if (target.mode === 'staging' && apply) {
    throw new Error('REFUSING TO RUN: staging backfill must use the protected admin callable after deploy');
  }
  assertApplyAllowed(target, apply);

  if (target.mode === 'staging') {
    const account = await checkCredentials({ projectId: target.projectId, env });
    log(`staging dry run on ${target.projectId} as ${account}`);
  }

  const database = db || createDb(target);
  const snapshot = await database.collection('users').get();
  let missing = 0;
  let existing = 0;

  for (let i = 0; i < snapshot.docs.length; i += 400) {
    const docs = snapshot.docs.slice(i, i + 400);
    if (!apply) {
      for (const doc of docs) {
        const publicDoc = await database.collection('publicProfiles').doc(doc.id).get();
        if (publicDoc.exists) existing += 1;
        else missing += 1;
      }
      continue;
    }

    const batch = database.batch();
    for (const doc of docs) {
      batch.set(
        database.collection('publicProfiles').doc(doc.id),
        { ...publicProfileFromUser(doc.data()), updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    await batch.commit();
  }

  log(`${apply ? 'APPLIED' : 'DRY RUN'}: ${snapshot.size} users, ${missing} missing, ${existing} existing.`);
  if (!apply) log('No writes made. Run with --apply against the emulator only.');
}

if (require.main === module) {
  run().catch((error) => {
    console.error(error.code === 'BACKEND_GUARD' ? error.message : error);
    process.exit(1);
  });
}

module.exports = { publicProfileFromUser, run };
