'use strict';

// Actions for the back office in admin-dashboard. Each one checks for an admin
// and records who did what, and why, in adminAudit.

const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions');
const { HttpsError, onCall } = require('firebase-functions/v2/https');

// Safaricom normally answers within minutes. Settling sooner by hand could clash
// with a payment that is still on its way.
const WITHDRAWAL_WAIT_MS = 30 * 60 * 1000;
const NOTE_TARGETS = ['user', 'job', 'transaction', 'dispute'];
const AUDIENCES = { all: null, jobseekers: 'jobseeker', employers: 'employer' };

function requireId(value, name) {
  if (typeof value !== 'string' || !value || value.length > 200 || value.includes('/')) {
    throw new HttpsError('invalid-argument', `${name} is required.`);
  }
  return value;
}

function requireText(value, name, { min = 3, max = 500 } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < min || text.length > max) {
    throw new HttpsError(
      'invalid-argument',
      `${name} must be between ${min} and ${max} characters.`,
    );
  }
  return text;
}

function requireReceipt(value) {
  const receipt = String(value || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,14}$/.test(receipt)) {
    throw new HttpsError(
      'invalid-argument',
      'Enter the M-Pesa receipt number, such as SGH7X2K9QP.',
    );
  }
  return receipt;
}

module.exports = ({
  db,
  messaging,
  requireAdmin,
  recordAudit,
  sendNotificationToUser,
  declineOtherApplications,
  releaseJobPayment,
  prepareRefund,
  settleWithdrawal,
  refreshAverageRating,
}) => {
  const jobs = db.collection('jobs');
  const transactions = db.collection('transactions');

  /** Wraps an action so no function here can forget the admin check. */
  const adminCall = (handler, options = {}) =>
    onCall(options, async ({ data, auth }) => {
      requireAdmin(auth);
      return handler(data || {}, auth);
    });

  async function auditNow(auth, entry) {
    const batch = db.batch();
    recordAudit(batch, auth, entry);
    await batch.commit();
  }

  /** The same receipt cannot prove two different payments. */
  async function requireUnusedReceipt(transaction, receipt) {
    const used = await Promise.all(
      ['settlementReceipt', 'mpesaReceiptNumber'].map((field) =>
        transaction.get(transactions.where(field, '==', receipt)),
      ),
    );
    if (used.some((result) => result.docs.length > 0)) {
      throw new HttpsError(
        'already-exists',
        'That M-Pesa receipt is already recorded on another payment.',
      );
    }
  }

  async function requireNoOpenDispute(transaction, jobId) {
    const open = await transaction.get(
      db
        .collection('disputes')
        .where('jobId', '==', jobId)
        .where('status', 'in', ['open', 'investigating']),
    );
    if (open.docs.length > 0) {
      throw new HttpsError(
        'failed-precondition',
        'This job has an open dispute. Resolve the dispute instead.',
      );
    }
  }

  async function findAccount(lookup) {
    try {
      return await lookup();
    } catch (error) {
      if (['auth/user-not-found', 'auth/invalid-email'].includes(error.code)) {
        throw new HttpsError('not-found', 'No account was found.');
      }
      throw error;
    }
  }

  return {
    adminSetUserSuspended: adminCall(async (data, auth) => {
      const userId = requireId(data.userId, 'userId');
      const reason = requireText(data.reason, 'Reason');
      const suspended = data.suspended === true;
      if (userId === auth.uid) {
        throw new HttpsError('failed-precondition', 'You cannot suspend yourself.');
      }
      const account = await findAccount(() => admin.auth().getUser(userId));
      if (account.customClaims?.admin) {
        throw new HttpsError(
          'failed-precondition',
          'Remove this person from the team before suspending them.',
        );
      }
      await admin.auth().updateUser(userId, { disabled: suspended });
      if (suspended) await admin.auth().revokeRefreshTokens(userId);
      const batch = db.batch();
      batch.set(
        db.collection('users').doc(userId),
        { isSuspended: suspended, updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
      recordAudit(batch, auth, {
        action: suspended ? 'user_suspended' : 'user_reactivated',
        targetType: 'user',
        targetId: userId,
        reason,
      });
      await batch.commit();
      return { suspended };
    }),

    adminCancelJob: adminCall(async (data, auth) => {
      const jobId = requireId(data.jobId, 'jobId');
      const reason = requireText(data.reason, 'Reason');
      const jobRef = jobs.doc(jobId);
      const { job, paymentStatus } = await db.runTransaction(async (transaction) => {
        const current = (await transaction.get(jobRef)).data();
        if (!current) throw new HttpsError('not-found', 'Job not found.');
        if (current.status === 'payment_pending') {
          throw new HttpsError(
            'failed-precondition',
            'The employer is paying right now. Try again in a few minutes.',
          );
        }
        if (!['open', 'hired'].includes(current.status)) {
          throw new HttpsError('failed-precondition', 'This job is already closed.');
        }
        await requireNoOpenDispute(transaction, jobId);
        const refund =
          current.status === 'hired' ? await prepareRefund(transaction, jobId) : null;
        const status = refund ? refund() : current.paymentStatus || 'not_started';
        transaction.update(jobRef, {
          status: 'cancelled',
          paymentStatus: status,
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (current.hiredApplicationId) {
          transaction.update(
            db.collection('applications').doc(current.hiredApplicationId),
            { status: 'cancelled' },
          );
        }
        recordAudit(transaction, auth, {
          action: 'job_cancelled',
          targetType: 'job',
          targetId: jobId,
          reason,
          details: { previousStatus: current.status, paymentStatus: status },
        });
        return { job: current, paymentStatus: status };
      });
      await declineOtherApplications(jobId, job.hiredApplicationId);
      const title = job.title || 'your job';
      await Promise.all([
        sendNotificationToUser(
          job.employerId,
          'Job cancelled by Kazi',
          `"${title}" was cancelled. Reason: ${reason}`,
          { type: 'job_cancelled', jobId },
        ),
        sendNotificationToUser(
          job.hiredWorkerId,
          'Job cancelled by Kazi',
          `"${title}" was cancelled. Reason: ${reason}`,
          { type: 'job_cancelled', jobId },
        ),
      ]);
      return { status: 'cancelled', paymentStatus };
    }),

    adminReleaseJobPayment: adminCall(async (data, auth) => {
      const jobId = requireId(data.jobId, 'jobId');
      const reason = requireText(data.reason, 'Reason');
      const job = (await jobs.doc(jobId).get()).data();
      if (!job) throw new HttpsError('not-found', 'Job not found.');
      const { amount, alreadyReleased } = await releaseJobPayment(jobId, job.employerId);
      if (alreadyReleased) {
        throw new HttpsError('failed-precondition', 'The worker has already been paid.');
      }
      await auditNow(auth, {
        action: 'payment_released',
        targetType: 'job',
        targetId: jobId,
        reason,
        details: { amount, workerId: job.hiredWorkerId },
      });
      await sendNotificationToUser(
        job.hiredWorkerId,
        'Payment released',
        `KES ${amount.toFixed(0)} has been added to your Kazi wallet.`,
        { type: 'KAZI_PAYMENT', jobId },
      );
      return { amount };
    }),

    // Kazi does not send refunds itself. Staff pay through the M-Pesa portal and
    // record the receipt here.
    adminSettleRefund: adminCall(async (data, auth) => {
      const transactionId = requireId(data.transactionId, 'transactionId');
      const reason = requireText(data.reason, 'Note');
      const refunded = data.outcome === 'refunded';
      if (!refunded && data.outcome !== 'no_refund') {
        throw new HttpsError('invalid-argument', 'Choose a valid outcome.');
      }
      const receipt = refunded ? requireReceipt(data.receipt) : null;
      const amount = refunded ? Number(data.amount) : 0;
      if (refunded && !(amount > 0)) {
        throw new HttpsError('invalid-argument', 'Enter the amount you refunded.');
      }
      const paymentRef = transactions.doc(transactionId);
      const payment = await db.runTransaction(async (transaction) => {
        const current = (await transaction.get(paymentRef)).data();
        if (!current || !['job_payment', 'boost'].includes(current.type)) {
          throw new HttpsError('not-found', 'Payment not found.');
        }
        if (!['refund_due', 'needs_review'].includes(current.status)) {
          throw new HttpsError(
            'failed-precondition',
            'This payment is not waiting for a refund.',
          );
        }
        // A payment under review may have a wrong amount, so it has no upper limit.
        if (current.status === 'refund_due') {
          if (!refunded) {
            throw new HttpsError(
              'failed-precondition',
              'This refund was already decided, so it has to be paid.',
            );
          }
          if (amount !== current.amount) {
            throw new HttpsError(
              'invalid-argument',
              `The refund must be exactly KES ${current.amount}.`,
            );
          }
        }
        if (receipt) await requireUnusedReceipt(transaction, receipt);
        const jobRef = current.jobId ? jobs.doc(current.jobId) : null;
        const job = jobRef ? (await transaction.get(jobRef)).data() : null;
        const alertRef = db.collection('adminAlerts').doc(`payment_${transactionId}`);
        const alert = await transaction.get(alertRef);

        transaction.update(paymentRef, {
          status: refunded ? 'refunded' : 'closed',
          ...(refunded
            ? {
                settlementReceipt: receipt,
                refundedAmount: amount,
                refundedAt: FieldValue.serverTimestamp(),
              }
            : {}),
        });
        if (current.status === 'refund_due' && job?.paymentStatus === 'refund_due') {
          transaction.update(jobRef, {
            paymentStatus: 'refunded',
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        if (alert.exists) {
          transaction.update(alertRef, {
            status: 'resolved',
            resolvedBy: auth.uid,
            resolvedAt: FieldValue.serverTimestamp(),
          });
        }
        recordAudit(transaction, auth, {
          action: refunded ? 'refund_recorded' : 'payment_review_closed',
          targetType: 'transaction',
          targetId: transactionId,
          reason,
          details: { jobId: current.jobId || null, amount, receipt },
        });
        return current;
      });
      if (refunded) {
        await sendNotificationToUser(
          payment.userId,
          'Refund sent',
          `KES ${amount} was refunded to you through M-Pesa. Receipt: ${receipt}.`,
          { type: 'KAZI_PAYMENT', jobId: payment.jobId || '' },
        );
      }
      return { status: refunded ? 'refunded' : 'closed' };
    }),

    // For withdrawals Safaricom never answered. Check the M-Pesa portal first.
    adminSettleWithdrawal: adminCall(async (data, auth) => {
      const transactionId = requireId(data.transactionId, 'transactionId');
      const reason = requireText(data.reason, 'Note');
      const paid = data.outcome === 'paid';
      if (!paid && data.outcome !== 'not_paid') {
        throw new HttpsError('invalid-argument', 'Choose a valid outcome.');
      }
      const receipt = paid ? requireReceipt(data.receipt) : null;
      const payoutRef = transactions.doc(transactionId);
      const payout = await db.runTransaction(async (transaction) => {
        const current = (await transaction.get(payoutRef)).data();
        if (!current || current.type !== 'withdrawal') {
          throw new HttpsError('not-found', 'Withdrawal not found.');
        }
        if (current.status !== 'processing') {
          throw new HttpsError('failed-precondition', 'This withdrawal is already settled.');
        }
        const age = Date.now() - (current.createdAt?.toMillis?.() ?? Date.now());
        if (age < WITHDRAWAL_WAIT_MS) {
          throw new HttpsError(
            'failed-precondition',
            'Safaricom may still answer. Wait until the withdrawal is 30 minutes old.',
          );
        }
        if (receipt) await requireUnusedReceipt(transaction, receipt);
        settleWithdrawal(transaction, payoutRef, current, paid, {
          resultDescription: paid ? 'Confirmed by Kazi' : 'Returned to wallet by Kazi',
          ...(receipt ? { settlementReceipt: receipt } : {}),
        });
        recordAudit(transaction, auth, {
          action: paid ? 'withdrawal_confirmed' : 'withdrawal_returned',
          targetType: 'transaction',
          targetId: transactionId,
          reason,
          details: { workerId: current.workerId, amount: current.amount, receipt },
        });
        return current;
      });
      await sendNotificationToUser(
        payout.workerId,
        paid ? 'Withdrawal completed' : 'Withdrawal returned',
        paid
          ? `Your withdrawal of KES ${payout.amount} was sent to M-Pesa.`
          : `Your withdrawal of KES ${payout.amount} did not go through and is back in your wallet.`,
        { type: 'KAZI_PAYMENT' },
      );
      return { status: paid ? 'completed' : 'failed' };
    }),

    adminSendMessage: adminCall(
      async (data, auth) => {
        const title = requireText(data.title, 'Title', { max: 80 });
        const body = requireText(data.body, 'Message', { max: 500 });
        if (data.userId) {
          const userId = requireId(data.userId, 'userId');
          await auditNow(auth, {
            action: 'message_sent',
            targetType: 'user',
            targetId: userId,
            details: { title, body },
          });
          await sendNotificationToUser(userId, title, body, { type: 'admin_message' });
          return { recipients: 1 };
        }

        if (typeof data.audience !== 'string' || !Object.hasOwn(AUDIENCES, data.audience)) {
          throw new HttpsError('invalid-argument', 'Choose who receives this message.');
        }
        const isPromotion = data.isPromotion === true;
        // Recorded first, so a broadcast that fails halfway is still on record.
        await auditNow(auth, {
          action: 'broadcast_sent',
          targetType: 'audience',
          targetId: data.audience,
          details: { title, body, isPromotion },
        });
        const role = AUDIENCES[data.audience];
        let recipients = 0;
        let delivered = 0;
        let last;
        for (;;) {
          let page = db.collection('users').orderBy('__name__').limit(400);
          if (last) page = page.startAfter(last);
          const users = await page.get();
          if (users.empty) break;
          last = users.docs[users.docs.length - 1];
          const chosen = users.docs.filter((user) => {
            const profile = user.data();
            return (
              (!role || profile.role === role) &&
              !profile.isSuspended &&
              // Marketing needs a clear yes. The app's switch is off by default.
              (!isPromotion || profile.notificationSettings?.promotions === true)
            );
          });
          if (chosen.length === 0) continue;
          const type = isPromotion ? 'promotion' : 'admin_message';
          const batch = db.batch();
          for (const user of chosen) {
            batch.set(db.collection('notifications').doc(), {
              userId: user.id,
              title,
              body,
              data: { type },
              read: false,
              createdAt: FieldValue.serverTimestamp(),
            });
          }
          await batch.commit();
          recipients += chosen.length;
          const tokens = chosen.map((user) => user.data().fcmToken).filter(Boolean);
          if (tokens.length === 0) continue;
          try {
            const result = await messaging.sendEachForMulticast({
              tokens,
              notification: { title, body },
              data: { type },
            });
            delivered += result.successCount;
          } catch (error) {
            // Keep going, so one bad page does not stop the rest.
            logger.warn('Broadcast push failed', { error: error.message });
          }
        }
        return { recipients, delivered };
      },
      { timeoutSeconds: 540 },
    ),

    // Private messages are only opened for a dispute, and each time is recorded.
    adminGetConversation: adminCall(async (data, auth) => {
      const disputeId = requireId(data.disputeId, 'disputeId');
      const dispute = (await db.collection('disputes').doc(disputeId).get()).data();
      if (!dispute) throw new HttpsError('not-found', 'Dispute not found.');
      const job = (await jobs.doc(dispute.jobId).get()).data();
      const workerId =
        dispute.reporterId === job?.employerId ? dispute.reportedId : dispute.reporterId;
      const messages = await db
        .collection('chats')
        .doc(`${dispute.jobId}_${workerId}`)
        .collection('messages')
        .orderBy('timestamp', 'desc')
        .limit(200)
        .get();
      await auditNow(auth, {
        action: 'conversation_viewed',
        targetType: 'dispute',
        targetId: disputeId,
        details: { jobId: dispute.jobId },
      });
      return {
        messages: messages.docs.reverse().map((message) => {
          const { senderId, text, imageUrl, timestamp } = message.data();
          return {
            id: message.id,
            from: senderId === job?.employerId ? 'employer' : 'worker',
            text: text || '',
            imageUrl: imageUrl || null,
            sentAt: timestamp?.toMillis?.() ?? null,
          };
        }),
      };
    }),

    adminRemoveRating: adminCall(async (data, auth) => {
      const ratingId = requireId(data.ratingId, 'ratingId');
      const reason = requireText(data.reason, 'Reason');
      const ratingRef = db.collection('ratings').doc(ratingId);
      const revieweeId = await db.runTransaction(async (transaction) => {
        const rating = (await transaction.get(ratingRef)).data();
        if (!rating) throw new HttpsError('not-found', 'Review not found.');
        transaction.delete(ratingRef);
        recordAudit(transaction, auth, {
          action: 'review_removed',
          targetType: 'user',
          targetId: rating.revieweeId,
          reason,
          details: {
            ratingId,
            reviewerId: rating.reviewerId,
            stars: rating.stars,
            comment: rating.comment || '',
          },
        });
        return rating.revieweeId;
      });
      await refreshAverageRating(revieweeId);
      return { removed: true };
    }),

    adminResolveAlert: adminCall(async (data, auth) => {
      const alertId = requireId(data.alertId, 'alertId');
      const reason = requireText(data.reason, 'Note');
      const alertRef = db.collection('adminAlerts').doc(alertId);
      await db.runTransaction(async (transaction) => {
        if (!(await transaction.get(alertRef)).exists) {
          throw new HttpsError('not-found', 'Alert not found.');
        }
        transaction.update(alertRef, {
          status: 'resolved',
          resolvedBy: auth.uid,
          resolvedAt: FieldValue.serverTimestamp(),
        });
        recordAudit(transaction, auth, {
          action: 'alert_resolved',
          targetType: 'alert',
          targetId: alertId,
          reason,
        });
      });
      return { status: 'resolved' };
    }),

    adminAddNote: adminCall(async (data, auth) => {
      const targetId = requireId(data.targetId, 'targetId');
      if (!NOTE_TARGETS.includes(data.targetType)) {
        throw new HttpsError('invalid-argument', 'Choose what the note is about.');
      }
      await auditNow(auth, {
        action: 'note_added',
        targetType: data.targetType,
        targetId,
        reason: requireText(data.note, 'Note', { max: 1000 }),
      });
      return { saved: true };
    }),

    adminSaveCategoryRates: adminCall(async (data, auth) => {
      const rates = Array.isArray(data.rates) ? data.rates.slice(0, 50) : [];
      const clean = rates.map((rate) => {
        const baseHourlyRate = Number(rate?.baseHourlyRate);
        if (!(baseHourlyRate >= 50 && baseHourlyRate <= 10000)) {
          throw new HttpsError(
            'invalid-argument',
            'Each hourly rate must be between KES 50 and KES 10,000.',
          );
        }
        return {
          category: requireText(rate.category, 'Category', { min: 2, max: 60 }),
          baseHourlyRate,
        };
      });
      if (clean.length === 0) {
        throw new HttpsError('invalid-argument', 'There are no rates to save.');
      }
      const batch = db.batch();
      batch.set(db.collection('settings').doc('category_rates'), {
        rates: clean,
        updatedAt: FieldValue.serverTimestamp(),
      });
      recordAudit(batch, auth, {
        action: 'rates_changed',
        targetType: 'settings',
        targetId: 'category_rates',
        details: Object.fromEntries(clean.map((r) => [r.category, r.baseHourlyRate])),
      });
      await batch.commit();
      return { saved: clean.length };
    }),

    adminListTeam: adminCall(async () => {
      const team = [];
      let pageToken;
      do {
        const page = await admin.auth().listUsers(1000, pageToken);
        for (const user of page.users) {
          if (!user.customClaims?.admin) continue;
          team.push({
            uid: user.uid,
            email: user.email || null,
            name: user.displayName || null,
            lastSignInAt: user.metadata.lastSignInTime || null,
            hasTwoStep: Boolean(user.multiFactor?.enrolledFactors?.length),
          });
        }
        pageToken = page.pageToken;
      } while (pageToken);
      return { team };
    }),

    // For someone who lost their phone. They set up a new one at the next sign-in.
    adminResetTwoStep: adminCall(async (data, auth) => {
      const uid = requireId(data.uid, 'uid');
      const reason = requireText(data.reason, 'Reason');
      if (uid === auth.uid) {
        throw new HttpsError('failed-precondition', 'Ask a teammate to reset yours.');
      }
      const account = await findAccount(() => admin.auth().getUser(uid));
      if (!account.customClaims?.admin) {
        throw new HttpsError('failed-precondition', 'This person is not on the team.');
      }
      await admin.auth().updateUser(uid, { multiFactor: { enrolledFactors: null } });
      await admin.auth().revokeRefreshTokens(uid);
      await auditNow(auth, {
        action: 'two_step_reset',
        targetType: 'user',
        targetId: uid,
        reason,
        details: { email: account.email || null },
      });
      return { uid };
    }),

    adminSetTeamMember: adminCall(async (data, auth) => {
      const email = requireText(data.email, 'Email', { max: 200 }).toLowerCase();
      const reason = requireText(data.reason, 'Reason');
      const isMember = data.isMember === true;
      const account = await findAccount(() => admin.auth().getUserByEmail(email));
      // This also guarantees that at least one admin is always left.
      if (account.uid === auth.uid) {
        throw new HttpsError('failed-precondition', 'You cannot change your own access.');
      }
      if (isMember && account.disabled) {
        throw new HttpsError('failed-precondition', 'This account is suspended.');
      }
      const claims = { ...account.customClaims };
      if (isMember) claims.admin = true;
      else delete claims.admin;
      await admin.auth().setCustomUserClaims(account.uid, claims);
      if (!isMember) await admin.auth().revokeRefreshTokens(account.uid);
      await auditNow(auth, {
        action: isMember ? 'admin_added' : 'admin_removed',
        targetType: 'user',
        targetId: account.uid,
        reason,
        details: { email },
      });
      return { uid: account.uid };
    }),
  };
};
