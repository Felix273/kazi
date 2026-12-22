// Runs the back office actions against the real rules and functions in the
// Firebase emulators, mostly to prove what they refuse to do.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
} from 'firebase/firestore';
import { ADMIN, PROJECT, call } from './helpers.js';

setLogLevel('silent');
const AUTH = `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}`;
const owner = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const RECEIPT = 'SGH7X2K9QP';
const reason = 'Checked with both sides';
let env;

const asAdmin = (name, data) => call(name, 'boss', data, { ...ADMIN, email: 'boss@example.com' });
const refused = (promise, pattern) => assert.rejects(promise, { message: pattern });

/** Reads or writes without the rules, to set up and inspect data. */
async function raw(action) {
  let result;
  await env.withSecurityRulesDisabled(async (context) => {
    result = await action(context.firestore());
  });
  return result;
}
const get = (path) => raw(async (db) => (await getDoc(doc(db, path))).data());
const set = (path, data) => raw((db) => setDoc(doc(db, path), data));
const audits = (action) =>
  raw(async (db) => {
    const found = await getDocs(query(collection(db, 'adminAudit'), where('action', '==', action)));
    return found.docs.map((entry) => entry.data());
  });

async function account(uid, claims = {}) {
  const response = await fetch(`${AUTH}/accounts`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({ localId: uid, email: `${uid}@example.com`, password: 'password1' }),
  });
  assert.ok(response.ok, await response.text());
  await fetch(`${AUTH}/accounts:update`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({ localId: uid, customAttributes: JSON.stringify(claims) }),
  });
}

async function lookUp(uid) {
  const response = await fetch(`${AUTH}/accounts:lookup`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({ localId: [uid] }),
  });
  return (await response.json()).users[0];
}

const minutesAgo = (minutes) => Timestamp.fromMillis(Date.now() - minutes * 60000);

/** A job that was hired with real money. */
async function hiredJob({ job = {}, payment = {} } = {}) {
  await set('jobs/job1', {
    title: 'Clean a house',
    employerId: 'employer',
    hiredWorkerId: 'worker',
    hiredApplicationId: 'job1_worker',
    status: 'hired',
    paymentStatus: 'escrowed',
    salaryKES: 100,
    ...job,
  });
  await set('applications/job1_worker', { jobId: 'job1', workerId: 'worker', status: 'accepted' });
  await set('transactions/pay1', {
    type: 'job_payment',
    status: 'escrowed',
    userId: 'employer',
    employerId: 'employer',
    workerId: 'worker',
    jobId: 'job1',
    amount: 110,
    workerEarns: 95,
    mpesaReceiptNumber: 'AAA1111111',
    ...payment,
  });
}

const dispute = (id, reporterId, reportedId) =>
  set(`disputes/${id}`, { jobId: 'job1', reporterId, reportedId, status: 'open' });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: {
      host: '127.0.0.1',
      port: 8181,
      rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
    },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/accounts`, {
    method: 'DELETE',
    headers: owner,
  });
  await account('boss', { admin: true });
  await account('worker');
  await account('employer');
  await set('users/worker', { name: 'Wanjiru', role: 'jobseeker' });
  await set('users/employer', { name: 'Shop', role: 'employer' });
});

after(() => env?.cleanup());

test('every back office function refuses people who are not admins', async () => {
  const source = readFileSync(new URL('../functions/admin.js', import.meta.url), 'utf8');
  const names = [...source.matchAll(/^ {4}(admin\w+): adminCall\(/gm)].map((match) => match[1]);
  assert.equal(names.length, 14);
  for (const name of names) {
    await refused(call(name, 'worker', {}), /Admin access required/);
    await refused(call(name, null, {}), /must be signed in/);
    await refused(call(name, 'boss', {}, { admin: true }), /authenticator code/);
  }
});

test('the history is written by the server and cannot be changed', async () => {
  await asAdmin('adminAddNote', { targetType: 'user', targetId: 'worker', note: 'Called twice' });
  const [entry] = await audits('note_added');
  assert.equal(entry.actorId, 'boss');
  assert.equal(entry.actorEmail, 'boss@example.com');
  assert.equal(entry.reason, 'Called twice');

  const admin = env.authenticatedContext('boss', ADMIN).firestore();
  const entries = await assertSucceeds(getDocs(collection(admin, 'adminAudit')));
  await assertFails(updateDoc(entries.docs[0].ref, { reason: 'Nothing' }));
  await assertFails(setDoc(doc(admin, 'adminAudit/fake'), { action: 'x' }));
  await assertFails(setDoc(doc(admin, 'settings/category_rates'), { rates: [] }));
  const worker = env.authenticatedContext('worker').firestore();
  await assertFails(getDocs(collection(worker, 'adminAudit')));
});

test('suspending blocks sign-in and withdrawals until it is lifted', async () => {
  await set('wallets/worker', { balanceKES: 500 });
  await refused(asAdmin('adminSetUserSuspended', { userId: 'worker', suspended: true }), /Reason/);
  await refused(
    asAdmin('adminSetUserSuspended', { userId: 'boss', suspended: true, reason }),
    /cannot suspend yourself/,
  );
  await asAdmin('adminSetUserSuspended', { userId: 'worker', suspended: true, reason });
  assert.equal((await lookUp('worker')).disabled, true);
  const withdraw = () => call('initiateB2CPayout', 'worker', { amount: 50, phone: '0700000000' });
  await refused(withdraw(), /suspended/);
  assert.equal((await get('wallets/worker')).balanceKES, 500);

  await asAdmin('adminSetUserSuspended', { userId: 'worker', suspended: false, reason });
  assert.notEqual((await lookUp('worker')).disabled, true);
  assert.equal((await withdraw()).status, 'completed');
  assert.equal((await audits('user_suspended')).length, 1);
});

test('team access can be given and removed, but not your own', async () => {
  const change = (email, isMember) => asAdmin('adminSetTeamMember', { email, isMember, reason });
  await refused(change('nobody@example.com', true), /No account/);
  await refused(change('boss@example.com', false), /your own access/);
  await change('Worker@Example.com', true);
  const { team } = await asAdmin('adminListTeam', {});
  assert.deepEqual(team.map((member) => member.uid).sort(), ['boss', 'worker']);
  await refused(
    asAdmin('adminSetUserSuspended', { userId: 'worker', suspended: true, reason }),
    /Remove this person from the team/,
  );
  await change('worker@example.com', false);
  assert.equal((await asAdmin('adminListTeam', {})).team.length, 1);
});

test('cancelling a hired job queues one exact refund, with a receipt used once', async () => {
  await hiredJob();
  await asAdmin('adminCancelJob', { jobId: 'job1', reason });
  assert.equal((await get('jobs/job1')).status, 'cancelled');
  assert.equal((await get('jobs/job1')).paymentStatus, 'refund_due');
  assert.equal((await get('transactions/pay1')).status, 'refund_due');
  assert.equal((await get('applications/job1_worker')).status, 'cancelled');
  await refused(asAdmin('adminCancelJob', { jobId: 'job1', reason }), /already closed/);
  await refused(asAdmin('adminReleaseJobPayment', { jobId: 'job1', reason }), /not held in escrow/);

  const settle = (extra) =>
    asAdmin('adminSettleRefund', {
      transactionId: 'pay1',
      outcome: 'refunded',
      amount: 110,
      receipt: RECEIPT,
      reason,
      ...extra,
    });
  await refused(settle({ receipt: 'no' }), /receipt number/);
  await refused(settle({ amount: 1100 }), /exactly KES 110/);
  await refused(settle({ outcome: 'no_refund' }), /has to be paid/);
  await refused(settle({ receipt: 'AAA1111111' }), /already recorded/);
  await settle();
  assert.equal((await get('transactions/pay1')).status, 'refunded');
  assert.equal((await get('jobs/job1')).paymentStatus, 'refunded');
  await refused(settle(), /not waiting for a refund/);

  await set('transactions/pay2', { type: 'boost', status: 'refund_due', amount: 110, userId: 'employer' });
  await refused(settle({ transactionId: 'pay2' }), /already recorded/);
  assert.equal(await get('wallets/worker'), undefined);
});

test('a paid worker rules out a refund, and is only paid once', async () => {
  await hiredJob();
  await asAdmin('adminReleaseJobPayment', { jobId: 'job1', reason });
  assert.equal((await get('wallets/worker')).balanceKES, 95);
  assert.equal((await get('transactions/pay1')).status, 'released');
  await refused(asAdmin('adminReleaseJobPayment', { jobId: 'job1', reason }), /already been paid/);
  await dispute('d1', 'employer', 'worker');
  await refused(
    asAdmin('resolveDispute', { disputeId: 'd1', resolution: reason, outcome: 'refund_employer' }),
    /already been paid/,
  );
  assert.equal((await get('disputes/d1')).status, 'open');
  assert.equal((await get('wallets/worker')).balanceKES, 95);
});

test('demo payments never enter the refund queue', async () => {
  await hiredJob({ payment: { isDemo: true } });
  await asAdmin('adminCancelJob', { jobId: 'job1', reason });
  assert.equal((await get('transactions/pay1')).status, 'refunded');
});

const frozenJob = async () => {
  await hiredJob({ job: { paymentStatus: 'frozen' }, payment: { status: 'frozen' } });
  await dispute('d1', 'employer', 'worker');
  await dispute('d2', 'worker', 'employer');
};
const decide = (outcome) =>
  asAdmin('resolveDispute', { disputeId: 'd1', resolution: reason, outcome });

test('a dispute can refund the employer, which settles both sides', async () => {
  await frozenJob();
  await refused(asAdmin('adminCancelJob', { jobId: 'job1', reason }), /open dispute/);
  await refused(decide('something'), /valid outcome/);
  await decide('refund_employer');
  assert.equal((await get('transactions/pay1')).status, 'refund_due');
  assert.equal((await get('jobs/job1')).paymentStatus, 'refund_due');
  assert.equal((await get('disputes/d1')).status, 'resolved');
  assert.equal((await get('disputes/d2')).status, 'resolved');
  await refused(decide('pay_worker'), /already resolved/);
  assert.equal(await get('wallets/worker'), undefined);
});

test('a dispute can pay the worker or let the job continue', async () => {
  await frozenJob();
  await decide('pay_worker');
  assert.equal((await get('wallets/worker')).balanceKES, 95);
  assert.equal((await get('jobs/job1')).status, 'completed');

  await env.clearFirestore();
  await frozenJob();
  await decide('continue_job');
  assert.equal((await get('jobs/job1')).status, 'hired');
  assert.equal((await get('jobs/job1')).paymentStatus, 'escrowed');
  assert.equal((await get('transactions/pay1')).status, 'escrowed');
});

test('a failed payout keeps the dispute open and the money frozen', async () => {
  await frozenJob();
  await set('transactions/pay1', { type: 'job_payment', status: 'failed', jobId: 'job1' });
  await refused(decide('pay_worker'), /No payment was received/);
  assert.equal((await get('disputes/d1')).status, 'open');
  assert.equal((await get('jobs/job1')).paymentStatus, 'frozen');
});

test('stuck withdrawals are settled once, and not too early', async () => {
  const stuck = (createdAt) =>
    set('transactions/w1', {
      type: 'withdrawal',
      status: 'processing',
      userId: 'worker',
      workerId: 'worker',
      amount: 60,
      createdAt,
    });
  await set('wallets/worker', { balanceKES: 40, pendingWithdrawal: 60 });
  const settle = (extra) =>
    asAdmin('adminSettleWithdrawal', { transactionId: 'w1', reason, ...extra });
  await stuck(minutesAgo(5));
  await refused(settle({ outcome: 'not_paid' }), /30 minutes/);
  await stuck(minutesAgo(45));
  await refused(settle({ outcome: 'paid' }), /receipt number/);
  await settle({ outcome: 'not_paid' });
  await refused(settle({ outcome: 'not_paid' }), /already settled/);
  let wallet = await get('wallets/worker');
  assert.equal(wallet.balanceKES, 100);
  assert.equal(wallet.pendingWithdrawal, 0);

  await set('wallets/worker', { balanceKES: 40, pendingWithdrawal: 60 });
  await stuck(minutesAgo(45));
  await settle({ outcome: 'paid', receipt: RECEIPT });
  wallet = await get('wallets/worker');
  assert.equal(wallet.balanceKES, 40);
  assert.equal(wallet.totalWithdrawnKES, 60);
});

test('a payment under review can be closed, along with its alert', async () => {
  await set('transactions/r1', { type: 'boost', status: 'needs_review', amount: 50, userId: 'employer' });
  await set('adminAlerts/payment_r1', { status: 'open', type: 'payment_review' });
  await asAdmin('adminSettleRefund', { transactionId: 'r1', outcome: 'no_refund', reason });
  assert.equal((await get('transactions/r1')).status, 'closed');
  assert.equal((await get('adminAlerts/payment_r1')).status, 'resolved');
});

test('broadcasts reach the right people and respect the marketing choice', async () => {
  await set('users/worker2', {
    role: 'jobseeker',
    notificationSettings: { promotions: true },
  });
  await set('users/worker3', { role: 'jobseeker', isSuspended: true });
  const send = (extra) =>
    asAdmin('adminSendMessage', { title: 'Hello', body: 'News from Kazi', ...extra });
  assert.equal((await send({ audience: 'all' })).recipients, 3);
  assert.equal((await send({ audience: 'jobseekers' })).recipients, 2);
  assert.equal((await send({ audience: 'all', isPromotion: true })).recipients, 1);
  await refused(send({ audience: 'toString' }), /Choose who/);
  assert.equal((await send({ userId: 'worker' })).recipients, 1);
});

test('dispute conversations open for the case only, and are recorded', async () => {
  await hiredJob();
  await dispute('d1', 'employer', 'worker');
  await set('chats/job1_worker', { employerId: 'employer', workerId: 'worker' });
  await set('chats/job1_worker/messages/m1', {
    senderId: 'worker',
    text: 'On my way',
    timestamp: Timestamp.now(),
  });
  const { messages } = await asAdmin('adminGetConversation', { disputeId: 'd1' });
  assert.deepEqual([messages.length, messages[0].from, messages[0].text], [1, 'worker', 'On my way']);
  assert.equal((await audits('conversation_viewed')).length, 1);
});

test('removing a review corrects the average', async () => {
  // Its own user: the average is also updated in the background, after this test.
  const review = (id, stars) =>
    set(`ratings/${id}`, { revieweeId: 'reviewed', reviewerId: 'employer', stars, comment: 'Text' });
  await review('a', 1);
  await review('b', 5);
  await asAdmin('adminRemoveRating', { ratingId: 'a', reason });
  assert.equal(await get('ratings/a'), undefined);
  assert.equal((await get('users/reviewed')).averageRating, 5);
  assert.equal((await audits('review_removed'))[0].details.comment, 'Text');
});

test('rates are checked and saved, and alerts are closed', async () => {
  const save = (baseHourlyRate) =>
    asAdmin('adminSaveCategoryRates', { rates: [{ category: 'Cleaning', baseHourlyRate }] });
  await refused(save(0), /between KES 50/);
  await save(320);
  assert.equal((await get('settings/category_rates')).rates[0].baseHourlyRate, 320);
  await set('adminAlerts/a1', { status: 'open' });
  await asAdmin('adminResolveAlert', { alertId: 'a1', reason });
  assert.equal((await get('adminAlerts/a1')).status, 'resolved');
});

test('a password alone gives no admin access', async () => {
  await set('wallets/w1', { balanceKES: 5 });
  const read = (claims) =>
    getDoc(doc(env.authenticatedContext('boss', claims).firestore(), 'wallets/w1'));
  await assertSucceeds(read(ADMIN));
  await assertFails(read({ admin: true }));
  await refused(call('adminListTeam', 'boss', {}, { admin: true }), /authenticator code/);
});

test('a teammate can reset a lost second step, but not their own', async () => {
  await account('mate', { admin: true });
  await account('member');
  await fetch(`${AUTH}/accounts:update`, {
    method: 'POST',
    headers: owner,
    body: JSON.stringify({
      localId: 'mate',
      mfa: { enrollments: [{ mfaEnrollmentId: 'm1', phoneInfo: '+254700000001' }] },
    }),
  });
  const hasTwoStep = async () =>
    (await asAdmin('adminListTeam', {})).team.find((person) => person.uid === 'mate').hasTwoStep;
  assert.equal(await hasTwoStep(), true);
  await refused(asAdmin('adminResetTwoStep', { uid: 'boss', reason }), /teammate/);
  await refused(asAdmin('adminResetTwoStep', { uid: 'member', reason }), /not on the team/);
  await asAdmin('adminResetTwoStep', { uid: 'mate', reason });
  assert.equal(await hasTwoStep(), false);
  assert.equal((await audits('two_step_reset')).length, 1);
});
