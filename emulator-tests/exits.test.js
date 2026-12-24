// Leaving a hired job, disputes, and deleting an account.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, setLogLevel, updateDoc } from 'firebase/firestore';
import { getMetadata, ref, uploadBytes } from 'firebase/storage';
import { PROJECT, call, eventually } from './helpers.js';

setLogLevel('silent');
const AUTH = `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}`;
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const refused = (promise, pattern) => assert.rejects(promise, { message: pattern });
const HERE = { latitude: -1.35, longitude: 36.7 };
let env;

async function raw(action) {
  let result;
  await env.withSecurityRulesDisabled(async (context) => {
    result = await action(context.firestore());
  });
  return result;
}
const get = (path) => raw(async (db) => (await getDoc(doc(db, path))).data());
const set = (path, data) => raw((db) => setDoc(doc(db, path), data));
const change = (path, data) => raw((db) => updateDoc(doc(db, path), data));

/** An open job with two applicants, hired through the real demo payment. */
async function hire(workerId = 'worker') {
  await call('initiateSTKPush', 'employer', {
    jobId: 'job1',
    applicationId: `job1_${workerId}`,
    workerId,
    phone: '0700000000',
  });
}

before(async () => {
  const rules = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { host: '127.0.0.1', port: 8181, rules: rules('firestore.rules') },
    storage: { host: '127.0.0.1', port: 9199, rules: rules('storage.rules') },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await set('users/employer', { name: 'Shop', role: 'employer' });
  await set('users/worker', { name: 'Wanjiru', role: 'jobseeker' });
  await set('users/worker2', { name: 'Brian', role: 'jobseeker' });
  await set('jobs/job1', {
    title: 'Clean a house',
    employerId: 'employer',
    status: 'open',
    paymentStatus: 'not_started',
    salaryKES: 100,
    location: HERE,
  });
  for (const workerId of ['worker', 'worker2']) {
    await set(`applications/job1_${workerId}`, {
      jobId: 'job1',
      workerId,
      employerId: 'employer',
      status: 'pending',
    });
  }
});

after(() => env?.cleanup());

test('an employer cancels a hired job once and gets everything back', async () => {
  await hire();
  await refused(call('cancelHiredJob', 'worker2', { jobId: 'job1' }), /not part of this job/);
  await refused(call('cancelHiredJob', null, { jobId: 'job1' }), /must be signed in/);

  // Two quick taps, at the same moment.
  const results = await Promise.allSettled([
    call('cancelHiredJob', 'employer', { jobId: 'job1' }),
    call('cancelHiredJob', 'employer', { jobId: 'job1' }),
  ]);
  const done = results.filter((result) => result.status === 'fulfilled');
  assert.deepEqual(done.map((result) => result.value), [{ status: 'cancelled', refundedKES: 110 }]);
  assert.equal((await get('wallets/employer')).balanceKES, 110);
  assert.equal((await get('jobs/job1')).status, 'cancelled');
  assert.equal((await get('applications/job1_worker')).status, 'cancelled');
  assert.equal(await get('wallets/worker'), undefined);
});

test('a worker withdraws, the others are back in, and someone else can be hired', async () => {
  await hire();
  assert.equal((await get('applications/job1_worker2')).status, 'declined');
  const result = await call('cancelHiredJob', 'worker', { jobId: 'job1' });
  assert.deepEqual(result, { status: 'reopened', refundedKES: 110 });
  const job = await get('jobs/job1');
  assert.deepEqual([job.status, job.paymentStatus, job.hiredWorkerId], ['open', 'not_started', undefined]);
  assert.equal((await get('applications/job1_worker')).status, 'withdrawn');
  assert.equal((await get('applications/job1_worker2')).status, 'pending');
  assert.equal((await get('wallets/employer')).balanceKES, 110);

  await refused(hire('worker'), /no longer pending/);
  await hire('worker2');
  await call('recordCheckIn', 'worker2', { jobId: 'job1', ...HERE });
  await call('recordCheckOut', 'worker2', { jobId: 'job1', ...HERE });
  assert.equal((await get('wallets/worker2')).balanceKES, 95);
  // The first refund stands, and the second payment was not refunded.
  assert.equal((await get('wallets/employer')).balanceKES, 110);
});

test('an applicant the employer declined stays declined', async () => {
  await change('applications/job1_worker2', { status: 'declined' });
  await hire();
  await call('cancelHiredJob', 'worker', { jobId: 'job1' });
  assert.equal((await get('applications/job1_worker2')).status, 'declined');
});

test('nobody leaves after check-in or during a dispute', async () => {
  await hire();
  await call('recordCheckIn', 'worker', { jobId: 'job1', ...HERE });
  for (const uid of ['employer', 'worker']) {
    await refused(call('cancelHiredJob', uid, { jobId: 'job1' }), /already started/);
  }
  const report = (uid, workerId = 'worker') =>
    call('fileDispute', uid, { jobId: 'job1', applicationId: `job1_${workerId}`, reason: 'other' });
  // Not hired, so must not be able to freeze the money.
  await refused(report('worker2', 'worker2'), /hired worker can file/);
  await report('employer');
  assert.equal((await get('jobs/job1')).paymentStatus, 'frozen');
  await refused(call('cancelHiredJob', 'worker', { jobId: 'job1' }), /open dispute/);
  await refused(call('recordCheckOut', 'worker', { jobId: 'job1', ...HERE }), /open dispute/);
  await refused(call('processJobPayment', 'employer', { jobId: 'job1' }), /open dispute/);
  assert.equal(await get('wallets/worker'), undefined);
  assert.equal(await get('wallets/employer'), undefined);
});

test('a frozen job cannot be started', async () => {
  await hire();
  await call('fileDispute', 'worker', { jobId: 'job1', applicationId: 'job1_worker', reason: 'other' });
  await refused(call('recordCheckIn', 'worker', { jobId: 'job1', ...HERE }), /open dispute/);
});

test('cancelling an open job in the app declines its applicants', async () => {
  await change('jobs/job1', { status: 'cancelled' });
  await eventually(
    async () => (await get('applications/job1_worker')).status === 'declined',
    'the applicants were not told',
  );
});

test('an account with a job, dispute or money cannot be deleted', async () => {
  const leave = (uid) => call('deleteAccount', uid, {});
  await refused(leave(null), /must be signed in/);
  await hire();
  for (const uid of ['employer', 'worker']) await refused(leave(uid), /active job/);
  await call('cancelHiredJob', 'employer', { jobId: 'job1' });
  await refused(leave('employer'), /money in your Kazi wallet/);

  await set('disputes/d1', { jobId: 'job1', reporterId: 'x', reportedId: 'worker', status: 'open' });
  await refused(leave('worker'), /open dispute/);
  await set('transactions/w1', { type: 'withdrawal', status: 'processing', userId: 'worker2' });
  await refused(leave('worker2'), /still being processed/);
  await change('users/worker2', { isSuspended: true });
  await refused(leave('worker2'), /suspended/);
  for (const uid of ['employer', 'worker', 'worker2']) assert.ok(await get(`users/${uid}`));
});

test('deleting an account removes the person and their documents', async () => {
  const uid = 'leaver';
  await fetch(`${AUTH}/accounts`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({ localId: uid, email: 'leaver@example.com', password: 'password1' }),
  });
  await set(`users/${uid}`, { name: 'Leaver', role: 'jobseeker' });
  await set(`wallets/${uid}`, { balanceKES: 49.5 });
  await set(`identityVerifications/${uid}`, { status: 'verified', idNumber: '12345678' });
  await set('notifications/n1', { userId: uid, title: 'Hello' });
  await set('transactions/t1', { type: 'earning', status: 'completed', userId: uid, amount: 49.5 });
  await set('applications/job1_leaver', { jobId: 'job1', workerId: uid, status: 'pending' });
  await set('jobs/job9', { title: 'Old', employerId: uid, status: 'open' });
  const storage = env.authenticatedContext(uid).storage(`gs://${PROJECT}.appspot.com`);
  const document = ref(storage, `identity/${uid}/id.jpg`);
  await uploadBytes(document, new Uint8Array([1]), { contentType: 'image/jpeg' });

  assert.deepEqual(await call('deleteAccount', uid, {}), { status: 'deleted' });

  for (const path of [`users/${uid}`, `wallets/${uid}`, `identityVerifications/${uid}`, 'notifications/n1']) {
    assert.equal(await get(path), undefined, path);
  }
  await assert.rejects(getMetadata(document), { code: 'storage/object-not-found' });
  assert.equal((await get('jobs/job9')).status, 'cancelled');
  assert.equal((await get('applications/job1_leaver')).status, 'withdrawn');
  assert.ok(await get('transactions/t1'));
  const lookup = await fetch(`${AUTH}/accounts:lookup`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({ localId: [uid] }),
  });
  assert.equal((await lookup.json()).users, undefined);
  // Safe to run again if the app lost its connection the first time.
  assert.deepEqual(await call('deleteAccount', uid, {}), { status: 'deleted' });
});
