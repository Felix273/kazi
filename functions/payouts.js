'use strict';

const { FieldValue } = require('firebase-admin/firestore');

// A payout still waiting for Daraja's result. needs_review ones still settle if the real result shows up.
const ACTIVE = ['processing', 'needs_review'];

function idsMatch(stored, incoming) {
  return Boolean(
    (incoming.conversationId && stored.conversationId === incoming.conversationId) ||
      (incoming.originatorConversationId && stored.originatorConversationId === incoming.originatorConversationId),
  );
}

function isSuccess({ isTimeout, resultCode }) {
  return !isTimeout && resultCode === 0;
}

// Moves money for a payout exactly once; callers have already checked the payout is active.
function settle(db, transaction, payoutRef, payout, { success, resultDesc, isTimeout }) {
  transaction.update(payoutRef, {
    status: success ? 'completed' : 'failed',
    resultDescription: resultDesc || (isTimeout ? 'Timed out' : 'Failed'),
    completedAt: FieldValue.serverTimestamp(),
    earlyResult: FieldValue.delete(),
    flagReason: FieldValue.delete(),
  });
  transaction.set(
    db.collection('wallets').doc(payout.workerId),
    {
      pendingWithdrawal: FieldValue.increment(-payout.amount),
      ...(success
        ? { totalWithdrawnKES: FieldValue.increment(payout.amount) }
        : { balanceKES: FieldValue.increment(payout.amount) }),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

async function raiseAlert(db, payoutId, payout, reason) {
  await db.collection('adminAlerts').add({
    type: 'payout_needs_review',
    message: `Withdrawal ${payoutId} needs review: ${reason}`,
    transactionId: payoutId,
    userId: payout.userId ?? null,
    amount: payout.amount ?? null,
    reason,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });
}

// outcome: unknown | mismatch | duplicate | stored | applied
async function handleB2cCallback({ db, ref, result, isTimeout }) {
  const payoutRef = db.collection('transactions').doc(ref);
  let outcome = 'unknown';
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(payoutRef);
    const payout = snapshot.data();
    if (!snapshot.exists || payout.type !== 'withdrawal') {
      outcome = 'unknown';
      return;
    }
    if (!ACTIVE.includes(payout.status)) {
      outcome = 'duplicate';
      return;
    }
    if (!payout.conversationId && !payout.originatorConversationId) {
      // Daraja answered after (or before) we saved its ids: keep the first result for matching later.
      if (payout.earlyResult) {
        outcome = 'duplicate';
        return;
      }
      transaction.update(payoutRef, {
        earlyResult: {
          conversationId: result.conversationId ?? null,
          originatorConversationId: result.originatorConversationId ?? null,
          resultCode: result.resultCode ?? null,
          resultDesc: result.resultDesc ?? '',
          isTimeout: Boolean(isTimeout),
          receivedAt: FieldValue.serverTimestamp(),
        },
      });
      outcome = 'stored';
      return;
    }
    if (!idsMatch(payout, result)) {
      outcome = 'mismatch';
      return;
    }
    settle(db, transaction, payoutRef, payout, {
      success: isSuccess({ isTimeout, resultCode: result.resultCode }),
      resultDesc: result.resultDesc,
      isTimeout,
    });
    outcome = 'applied';
  });
  return { outcome };
}

// outcome: unknown | saved | settled | flagged
async function saveConversationIds({ db, payoutId, ids }) {
  const payoutRef = db.collection('transactions').doc(payoutId);
  let outcome = 'unknown';
  let payoutForAlert = null;
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(payoutRef);
    const payout = snapshot.data();
    if (!snapshot.exists || payout.type !== 'withdrawal') return;
    const incoming = {
      conversationId: ids.conversationId ?? null,
      originatorConversationId: ids.originatorConversationId ?? null,
    };
    transaction.update(payoutRef, incoming);
    const early = payout.earlyResult;
    if (!early || !ACTIVE.includes(payout.status)) {
      outcome = 'saved';
      return;
    }
    if (idsMatch(incoming, early)) {
      settle(db, transaction, payoutRef, payout, {
        success: isSuccess(early),
        resultDesc: early.resultDesc,
        isTimeout: early.isTimeout,
      });
      outcome = 'settled';
      return;
    }
    transaction.update(payoutRef, { status: 'needs_review', flagReason: 'early_result_mismatch', flaggedAt: FieldValue.serverTimestamp() });
    payoutForAlert = payout;
    outcome = 'flagged';
  });
  if (outcome === 'flagged') await raiseAlert(db, payoutId, payoutForAlert, 'early_result_mismatch');
  return { outcome };
}

// Flags, never moves money: an admin decides what happens to a stuck withdrawal.
async function sweepStuckPayouts({ db, now, thresholdMs }) {
  const cutoff = now.getTime() - thresholdMs;
  const snapshot = await db
    .collection('transactions')
    .where('type', '==', 'withdrawal')
    .where('status', '==', 'processing')
    .get();
  const flagged = [];
  for (const document of snapshot.docs) {
    const created = document.data().createdAt;
    const createdMs = created?.toDate ? created.toDate().getTime() : created instanceof Date ? created.getTime() : null;
    if (createdMs === null || createdMs > cutoff) continue;

    let reason = null;
    let payout = null;
    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(document.ref);
      payout = current.data();
      if (!current.exists || payout.status !== 'processing') return;
      reason =
        payout.conversationId || payout.originatorConversationId
          ? 'no_result'
          : payout.earlyResult
            ? 'early_result_unmatched'
            : 'no_conversation_id';
      transaction.update(document.ref, { status: 'needs_review', flagReason: reason, flaggedAt: FieldValue.serverTimestamp() });
    });
    if (reason) {
      await raiseAlert(db, document.id, payout, reason);
      flagged.push(document.id);
    }
  }
  return { flagged };
}

// definitive: Daraja never accepted the request (nothing sent, or a 4xx answer), so the held amount goes back.
// Otherwise the outcome is unknown and an admin decides; money is never refunded or retried automatically.
async function failB2cRequest({ db, payoutId, definitive, reason }) {
  const payoutRef = db.collection('transactions').doc(payoutId);
  let outcome = 'noop';
  let payoutForAlert = null;
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(payoutRef);
    const payout = snapshot.data();
    if (!snapshot.exists || payout.status !== 'processing') return;
    if (definitive) {
      transaction.update(payoutRef, { status: 'failed', failureReason: reason, completedAt: FieldValue.serverTimestamp() });
      transaction.set(
        db.collection('wallets').doc(payout.workerId),
        {
          balanceKES: FieldValue.increment(payout.amount),
          pendingWithdrawal: FieldValue.increment(-payout.amount),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      outcome = 'failed';
      return;
    }
    transaction.update(payoutRef, {
      status: 'needs_review',
      flagReason: 'request_outcome_unknown',
      failureReason: reason,
      flaggedAt: FieldValue.serverTimestamp(),
    });
    payoutForAlert = payout;
    outcome = 'flagged';
  });
  if (outcome === 'flagged') await raiseAlert(db, payoutId, payoutForAlert, 'request_outcome_unknown');
  return { outcome };
}

module.exports = { handleB2cCallback, saveConversationIds, sweepStuckPayouts, failB2cRequest };
