'use strict';

// Needs the Firestore emulator:  FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 node --test test/payouts.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const skip = emulator ? false : 'FIRESTORE_EMULATOR_HOST is not set';

let db;
let payouts;
let counter = 0;
const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000);

test.before(() => {
  if (!emulator) return;
  const admin = require('firebase-admin');
  admin.initializeApp({ projectId: 'demo-kazi-payouts' });
  db = admin.firestore();
  payouts = require('../payouts');
});

async function seed({ ids = {}, status = 'processing', createdAt = new Date(), balance = 600, pending = 500, withdrawn = 0 } = {}) {
  const id = `payout-${Date.now()}-${counter++}`;
  const userId = `user-${id}`;
  await db.collection('wallets').doc(userId).set({ userId, balanceKES: balance, pendingWithdrawal: pending, totalWithdrawnKES: withdrawn });
  await db.collection('transactions').doc(id).set({ type: 'withdrawal', userId, workerId: userId, amount: 500, status, createdAt, ...ids });
  return { id, userId };
}
const payout = async (id) => (await db.collection('transactions').doc(id).get()).data();
const wallet = async (userId) => {
  const w = (await db.collection('wallets').doc(userId).get()).data();
  return [w.balanceKES, w.pendingWithdrawal, w.totalWithdrawnKES];
};
const alertsFor = async (id) => (await db.collection('adminAlerts').where('transactionId', '==', id).get()).docs.map((d) => d.data());

const IDS = { conversationId: 'AG_1', originatorConversationId: 'orig-1' };
const success = { ...IDS, resultCode: 0, resultDesc: 'ok' };

test('result after the ids are saved settles the payout', { skip }, async () => {
  const { id, userId } = await seed({ ids: IDS });
  assert.equal((await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false })).outcome, 'applied');
  assert.equal((await payout(id)).status, 'completed');
  assert.deepEqual(await wallet(userId), [600, 0, 500]);
});

test('a result that arrives before the ids are saved is stored, not rejected and not applied', { skip }, async () => {
  const { id, userId } = await seed();
  const first = await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false });
  assert.equal(first.outcome, 'stored');
  const stored = await payout(id);
  assert.equal(stored.status, 'processing');
  assert.equal(stored.earlyResult.conversationId, 'AG_1');
  assert.deepEqual(await wallet(userId), [600, 500, 0]);
});

test('saving matching ids afterwards applies the stored result exactly once', { skip }, async () => {
  const { id, userId } = await seed();
  await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false });
  const saved = await payouts.saveConversationIds({ db, payoutId: id, ids: IDS });
  assert.equal(saved.outcome, 'settled');
  const done = await payout(id);
  assert.equal(done.status, 'completed');
  assert.equal(done.earlyResult, undefined);
  assert.deepEqual(await wallet(userId), [600, 0, 500]);
  const again = await payouts.saveConversationIds({ db, payoutId: id, ids: IDS });
  assert.notEqual(again.outcome, 'settled');
  assert.deepEqual(await wallet(userId), [600, 0, 500]);
});

test('saving ids with no early result just records them', { skip }, async () => {
  const { id, userId } = await seed();
  assert.equal((await payouts.saveConversationIds({ db, payoutId: id, ids: IDS })).outcome, 'saved');
  const saved = await payout(id);
  assert.equal(saved.status, 'processing');
  assert.equal(saved.conversationId, 'AG_1');
  assert.deepEqual(await wallet(userId), [600, 500, 0]);
});

test('an early result whose ids differ from the saved ones is flagged, never applied', { skip }, async () => {
  const { id, userId } = await seed();
  await payouts.handleB2cCallback({ db, ref: id, result: { ...success, conversationId: 'AG_other', originatorConversationId: 'orig-other' }, isTimeout: false });
  const saved = await payouts.saveConversationIds({ db, payoutId: id, ids: IDS });
  assert.equal(saved.outcome, 'flagged');
  const flagged = await payout(id);
  assert.equal(flagged.status, 'needs_review');
  assert.equal(flagged.flagReason, 'early_result_mismatch');
  assert.deepEqual(await wallet(userId), [600, 500, 0]);
  assert.equal((await alertsFor(id)).length, 1);
});

test('a timeout fails the payout and restores the balance, before or after the ids', { skip }, async () => {
  const after = await seed({ ids: IDS });
  assert.equal((await payouts.handleB2cCallback({ db, ref: after.id, result: { ...IDS, resultCode: null, resultDesc: '' }, isTimeout: true })).outcome, 'applied');
  assert.equal((await payout(after.id)).status, 'failed');
  assert.deepEqual(await wallet(after.userId), [1100, 0, 0]);

  const before = await seed();
  await payouts.handleB2cCallback({ db, ref: before.id, result: { ...IDS, resultCode: null, resultDesc: '' }, isTimeout: true });
  assert.deepEqual(await wallet(before.userId), [600, 500, 0]);
  await payouts.saveConversationIds({ db, payoutId: before.id, ids: IDS });
  assert.equal((await payout(before.id)).status, 'failed');
  assert.deepEqual(await wallet(before.userId), [1100, 0, 0]);
});

test('a failed result code restores the balance', { skip }, async () => {
  const { id, userId } = await seed({ ids: IDS });
  await payouts.handleB2cCallback({ db, ref: id, result: { ...IDS, resultCode: 2001, resultDesc: 'bad' }, isTimeout: false });
  assert.equal((await payout(id)).status, 'failed');
  assert.deepEqual(await wallet(userId), [1100, 0, 0]);
});

test('duplicate results are no-ops (settled and early)', { skip }, async () => {
  const { id, userId } = await seed({ ids: IDS });
  await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false });
  const dup = await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false });
  assert.equal(dup.outcome, 'duplicate');
  const timeoutAfter = await payouts.handleB2cCallback({ db, ref: id, result: { ...IDS, resultCode: null }, isTimeout: true });
  assert.equal(timeoutAfter.outcome, 'duplicate');
  assert.deepEqual(await wallet(userId), [600, 0, 500]);

  const early = await seed();
  await payouts.handleB2cCallback({ db, ref: early.id, result: success, isTimeout: false });
  const second = await payouts.handleB2cCallback({ db, ref: early.id, result: { ...success, resultCode: 1, resultDesc: 'later failure' }, isTimeout: false });
  assert.equal(second.outcome, 'duplicate');
  assert.equal((await payout(early.id)).earlyResult.resultCode, 0, 'the first early result is kept');
});

test('unknown refs, non-withdrawals and mismatching ids are rejected without changes', { skip }, async () => {
  assert.equal((await payouts.handleB2cCallback({ db, ref: 'does-not-exist', result: success, isTimeout: false })).outcome, 'unknown');
  await db.collection('transactions').doc('not-a-payout').set({ type: 'job_payment', status: 'processing' });
  assert.equal((await payouts.handleB2cCallback({ db, ref: 'not-a-payout', result: success, isTimeout: false })).outcome, 'unknown');
  const { id, userId } = await seed({ ids: IDS });
  const other = await payouts.handleB2cCallback({ db, ref: id, result: { ...success, conversationId: 'AG_x', originatorConversationId: 'orig-x' }, isTimeout: false });
  assert.equal(other.outcome, 'mismatch');
  assert.equal((await payout(id)).status, 'processing');
  assert.deepEqual(await wallet(userId), [600, 500, 0]);
});

test('a payout flagged for review still settles when its real result arrives', { skip }, async () => {
  const { id, userId } = await seed({ ids: IDS, status: 'needs_review' });
  assert.equal((await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false })).outcome, 'applied');
  assert.equal((await payout(id)).status, 'completed');
  assert.deepEqual(await wallet(userId), [600, 0, 500]);
});

test('sweep flags old processing payouts and never moves money', { skip }, async () => {
  const noId = await seed({ createdAt: hoursAgo(2) });
  const noResult = await seed({ ids: IDS, createdAt: hoursAgo(2) });
  const recent = await seed({ createdAt: new Date() });
  const done = await seed({ ids: IDS, status: 'completed', createdAt: hoursAgo(5), pending: 0, withdrawn: 500 });
  const before = await Promise.all([noId, noResult, recent, done].map((p) => wallet(p.userId)));

  const swept = await payouts.sweepStuckPayouts({ db, now: new Date(), thresholdMs: 30 * 60 * 1000 });
  assert.ok(swept.flagged.includes(noId.id) && swept.flagged.includes(noResult.id));
  assert.ok(!swept.flagged.includes(recent.id) && !swept.flagged.includes(done.id));

  assert.equal((await payout(noId.id)).status, 'needs_review');
  assert.equal((await payout(noId.id)).flagReason, 'no_conversation_id');
  assert.equal((await payout(noResult.id)).flagReason, 'no_result');
  assert.equal((await payout(recent.id)).status, 'processing');
  assert.equal((await payout(done.id)).status, 'completed');
  assert.equal((await alertsFor(noId.id)).length, 1);
  assert.equal((await alertsFor(noId.id))[0].type, 'payout_needs_review');

  const after = await Promise.all([noId, noResult, recent, done].map((p) => wallet(p.userId)));
  assert.deepEqual(after, before, 'the sweep must not change any wallet');

  const second = await payouts.sweepStuckPayouts({ db, now: new Date(), thresholdMs: 30 * 60 * 1000 });
  assert.ok(!second.flagged.includes(noId.id));
  assert.equal((await alertsFor(noId.id)).length, 1, 'no duplicate alerts');
});

test('sweep flags an unmatched early result as such', { skip }, async () => {
  const { id } = await seed({ createdAt: hoursAgo(2) });
  await payouts.handleB2cCallback({ db, ref: id, result: success, isTimeout: false });
  await payouts.sweepStuckPayouts({ db, now: new Date(), thresholdMs: 30 * 60 * 1000 });
  const flagged = await payout(id);
  assert.equal(flagged.status, 'needs_review');
  assert.equal(flagged.flagReason, 'early_result_unmatched');
});

test('a request Daraja definitively rejected restores the balance', { skip }, async () => {
  const { id, userId } = await seed();
  const result = await payouts.failB2cRequest({ db, payoutId: id, definitive: true, reason: 'Request failed with status code 400' });
  assert.equal(result.outcome, 'failed');
  assert.equal((await payout(id)).status, 'failed');
  assert.deepEqual(await wallet(userId), [1100, 0, 0]);
  const again = await payouts.failB2cRequest({ db, payoutId: id, definitive: true, reason: 'again' });
  assert.equal(again.outcome, 'noop');
  assert.deepEqual(await wallet(userId), [1100, 0, 0], 'a second failure cannot refund twice');
});

test('a request with an unknown outcome (timeout, network) is flagged and never refunded', { skip }, async () => {
  const { id, userId } = await seed();
  const result = await payouts.failB2cRequest({ db, payoutId: id, definitive: false, reason: 'timeout of 30000ms exceeded' });
  assert.equal(result.outcome, 'flagged');
  const flagged = await payout(id);
  assert.equal(flagged.status, 'needs_review');
  assert.equal(flagged.flagReason, 'request_outcome_unknown');
  assert.deepEqual(await wallet(userId), [600, 500, 0]);
  assert.equal((await alertsFor(id)).length, 1);
});
