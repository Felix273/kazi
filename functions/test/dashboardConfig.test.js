'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const modulePath = pathToFileURL(path.join(__dirname, '../../admin-dashboard/lib/firebaseConfig.ts')).href;

const full = {
  NEXT_PUBLIC_KAZI_ENV: 'staging',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'k',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'kazi-staging.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'kazi-staging',
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'kazi-staging.firebasestorage.app',
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '1',
  NEXT_PUBLIC_FIREBASE_APP_ID: '1:1:web:abc',
};

test('without NEXT_PUBLIC_KAZI_ENV=staging nothing changes (returns null, existing defaults apply)', async () => {
  const { stagingFirebaseConfig } = await import(modulePath);
  assert.equal(stagingFirebaseConfig({}), null);
  assert.equal(stagingFirebaseConfig({ ...full, NEXT_PUBLIC_KAZI_ENV: undefined }), null);
  assert.equal(stagingFirebaseConfig({ ...full, NEXT_PUBLIC_KAZI_ENV: 'production' }), null);
});

test('staging returns exactly the env values, with no fallback', async () => {
  const { stagingFirebaseConfig } = await import(modulePath);
  assert.deepEqual(stagingFirebaseConfig(full), {
    apiKey: 'k',
    authDomain: 'kazi-staging.firebaseapp.com',
    projectId: 'kazi-staging',
    storageBucket: 'kazi-staging.firebasestorage.app',
    messagingSenderId: '1',
    appId: '1:1:web:abc',
  });
});

test('staging with any missing value throws instead of falling back to another project', async () => {
  const { stagingFirebaseConfig } = await import(modulePath);
  for (const name of Object.keys(full).filter((key) => key !== 'NEXT_PUBLIC_KAZI_ENV')) {
    const env = { ...full, [name]: '' };
    assert.throws(() => stagingFirebaseConfig(env), new RegExp(name), `${name} should be required`);
  }
});

test('staging refuses a project id that is not kazi-staging', async () => {
  const { stagingFirebaseConfig } = await import(modulePath);
  assert.throws(
    () => stagingFirebaseConfig({ ...full, NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'kazi-e81ea' }),
    /kazi-staging/,
  );
});
