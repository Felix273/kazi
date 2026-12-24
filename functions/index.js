'use strict';

const crypto = require('node:crypto');

const axios = require('axios');
const admin = require('firebase-admin');
const { FieldValue, GeoPoint, Timestamp } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions');
const { setGlobalOptions } = require('firebase-functions/v2');
const {
  onDocumentCreated,
  onDocumentUpdated,
} = require('firebase-functions/v2/firestore');
const { HttpsError, onCall, onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const nodemailer = require('nodemailer');

admin.initializeApp();
const db = admin.firestore();
const messaging = admin.messaging();

// This region only supports 2nd generation functions.
setGlobalOptions({ region: 'africa-south1' });

// Kept in Google Secret Manager. Each function only gets the ones it uses, as
// environment variables. Everything else comes from .env.<project>.
const DARAJA_KEYS = ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET'];
const STK_SECRETS = { secrets: [...DARAJA_KEYS, 'MPESA_PASSKEY'] };
const B2C_SECRETS = { secrets: [...DARAJA_KEYS, 'MPESA_B2C_SECURITY_CREDENTIAL'] };
const EMAIL_SECRETS = { secrets: ['SMTP_PASSWORD'] };

function requireAuth(auth) {
  if (!auth) {
    throw new HttpsError(
      'unauthenticated',
      'You must be signed in to perform this action.',
    );
  }
  return auth.uid;
}

// Google adds this claim only when the person also entered their second step.
// The Firestore and Storage rules check the same two things.
const hasSecondStep = (auth) => Boolean(auth.token.firebase?.sign_in_second_factor);
const isAdmin = (auth) => auth.token.admin === true && hasSecondStep(auth);

function requireAdmin(auth) {
  requireAuth(auth);
  if (auth.token.admin !== true) {
    throw new HttpsError('permission-denied', 'Admin access required.');
  }
  if (!hasSecondStep(auth)) {
    throw new HttpsError('permission-denied', 'Sign in again with your authenticator code.');
  }
  return auth.uid;
}

// Back office history. `writer` is a batch or transaction, so an action and its
// record are saved together.
function recordAudit(writer, auth, { action, targetType, targetId, reason, details }) {
  writer.set(db.collection('adminAudit').doc(), {
    action,
    actorId: auth.uid,
    actorEmail: auth.token.email || null,
    targetType,
    targetId,
    reason: reason || null,
    details: details || null,
    createdAt: FieldValue.serverTimestamp(),
  });
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('254')) return digits;
  if (digits.length === 10 && digits.startsWith('0')) {
    return `254${digits.substring(1)}`;
  }
  if (digits.length === 9) return `254${digits}`;
  throw new HttpsError(
    'invalid-argument',
    'Enter a valid Kenyan phone number.',
  );
}

function mpesaBaseUrl() {
  return process.env.MPESA_ENV === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

function isMockPayments() {
  return String(process.env.MPESA_MOCK || '').toLowerCase() === 'true';
}

function requireMpesaConfig(keys, label = 'M-Pesa') {
  const missing = keys.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new HttpsError(
      'failed-precondition',
      `${label} is not configured. Missing: ${missing.join(', ')}`,
    );
  }
}

async function getAccessToken() {
  requireMpesaConfig(
    ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET'],
    'M-Pesa API access',
  );
  const auth = Buffer.from(
    `${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`,
  ).toString('base64');
  const response = await axios.get(
    `${mpesaBaseUrl()}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: { Authorization: `Basic ${auth}` },
      timeout: 20000,
    },
  );
  return response.data.access_token;
}

function timestamp() {
  const now = new Date();
  const pad = (number) => String(number).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

// Amounts always come from the salary. The totals stored on a job are written by
// the employer's app, so they are display values and are never charged or paid.
function jobAmounts(job) {
  const salary = Number(job.salaryKES);
  if (!Number.isFinite(salary) || salary <= 0) {
    throw new HttpsError(
      'failed-precondition',
      'This job does not have a valid salary.',
    );
  }
  const cents = (value) => Math.round(value * 100) / 100;
  return {
    amount: Math.max(1, Math.round(salary * 1.1)),
    workerEarns: cents(salary * 0.95),
    platformFee: cents(salary * 0.15),
  };
}

function hashCallbackToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// Daraja does not sign callbacks, so each payment gets its own secret URL. Only
// the hash is stored because users can read their own transactions.
async function createCallbackUrls(paymentRef, baseUrls) {
  const token = crypto.randomBytes(32).toString('hex');
  await paymentRef.set({ callbackTokenHash: hashCallbackToken(token) }, { merge: true });
  return baseUrls.map((baseUrl) => {
    const url = new URL(baseUrl);
    url.searchParams.set('tx', paymentRef.id);
    url.searchParams.set('token', token);
    return url.toString();
  });
}

async function verifiedCallbackPayment(req, types) {
  const { tx, token } = req.query || {};
  if (typeof tx !== 'string' || !/^[\w-]+$/.test(tx) || typeof token !== 'string') {
    return null;
  }
  const snapshot = await db.collection('transactions').doc(tx).get();
  const payment = snapshot.data();
  if (!payment?.callbackTokenHash || !types.includes(payment.type)) return null;
  const expected = Buffer.from(payment.callbackTokenHash, 'hex');
  const actual = Buffer.from(hashCallbackToken(token), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return null;
  }
  return { ...payment, id: snapshot.id };
}

// After a timeout or gateway error the request may still have been accepted, so
// money could move. Only a client error or a Daraja error code is a clear no.
function wasRejectedByMpesa(error) {
  const status = Number(error.response?.status);
  return (status >= 400 && status < 500) || Boolean(error.response?.data?.errorCode);
}

function stkPassword(time) {
  return Buffer.from(
    `${process.env.MPESA_SHORTCODE}${process.env.MPESA_PASSKEY}${time}`,
  ).toString('base64');
}

// Throws only when the customer definitely was not prompted.
async function sendStkPush({ paymentRef, amount, phone, reference, description }) {
  requireMpesaConfig(
    ['MPESA_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL'],
    'M-Pesa STK Push',
  );
  const accessToken = await getAccessToken();
  const [callbackUrl] = await createCallbackUrls(paymentRef, [
    process.env.MPESA_CALLBACK_URL,
  ]);
  const time = timestamp();
  let response;
  try {
    response = await axios.post(
      `${mpesaBaseUrl()}/mpesa/stkpush/v1/processrequest`,
      {
        BusinessShortCode: process.env.MPESA_SHORTCODE,
        Password: stkPassword(time),
        Timestamp: time,
        TransactionType: 'CustomerPayBillOnline',
        Amount: amount,
        PartyA: phone,
        PartyB: process.env.MPESA_SHORTCODE,
        PhoneNumber: phone,
        CallBackURL: callbackUrl,
        AccountReference: reference,
        TransactionDesc: description,
      },
      { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 30000 },
    );
  } catch (error) {
    if (wasRejectedByMpesa(error)) throw error;
    logger.warn('STK push outcome unknown', {
      transactionId: paymentRef.id,
      error: error.message,
    });
    return null;
  }
  if (String(response.data.ResponseCode) !== '0') {
    throw new Error(response.data.ResponseDescription || 'M-Pesa rejected the request.');
  }
  await paymentRef.set(
    {
      merchantRequestId: response.data.MerchantRequestID,
      checkoutRequestId: response.data.CheckoutRequestID,
      responseCode: response.data.ResponseCode,
      responseDescription: response.data.ResponseDescription,
    },
    { merge: true },
  );
  return response.data.CheckoutRequestID;
}

// A late callback must never reopen a payment that has already been dealt with.
const SETTLED_PAYMENT_STATUSES = [
  'escrowed',
  'frozen',
  'released',
  'needs_review',
  'refunded',
  'closed',
];

function isDemoPayment(payment) {
  return Boolean(
    payment.isDemo || /^(MOCK|DEMO)-/.test(payment.mpesaReceiptNumber || ''),
  );
}

// `receivedAmount` is what M-Pesa says arrived. Staff can return exactly that.
function flagPaymentForReview(
  transaction,
  paymentRef,
  payment,
  { message, receipt, receivedAmount },
) {
  transaction.set(
    paymentRef,
    {
      status: 'needs_review',
      reviewReason: message,
      receivedAmount: receivedAmount > 0 ? receivedAmount : null,
      mpesaReceiptNumber: receipt || null,
      completedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  transaction.set(db.collection('adminAlerts').doc(`payment_${paymentRef.id}`), {
    userId: payment.userId || null,
    type: 'payment_review',
    message,
    jobId: payment.jobId || null,
    transactionId: paymentRef.id,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });
}

async function sendNotificationToUser(userId, title, body, data = {}) {
  if (!userId) return;
  const userSnapshot = await db.collection('users').doc(userId).get();
  const user = userSnapshot.data() || {};
  const token = user.fcmToken;
  const settings = user.notificationSettings || {};
  const type = String(data.type || 'general');
  const preferenceKey =
    type === 'KAZI_NEW_JOB'
      ? 'newJobs'
      : type === 'chat_message'
        ? 'chat'
        : type === 'KAZI_PAYMENT'
          ? 'payments'
          : type === 'promotion'
            ? 'promotions'
            : 'applications';
  if (settings[preferenceKey] === false) return;

  await db.collection('notifications').add({
    userId,
    title,
    body,
    data,
    read: false,
    createdAt: FieldValue.serverTimestamp(),
  });
  if (!token) return;
  try {
    await messaging.send({
      token,
      notification: { title, body },
      data: Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, String(value)]),
      ),
      android: { priority: 'high' },
    });
  } catch (error) {
    logger.warn('FCM send failed', { userId, error: error.message });
  }
}

async function declineOtherApplications(jobId, selectedApplicationId) {
  const snapshot = await db
    .collection('applications')
    .where('jobId', '==', jobId)
    .where('status', 'in', ['pending', 'payment_pending'])
    .get();
  const batch = db.batch();
  for (const document of snapshot.docs) {
    if (document.id !== selectedApplicationId) {
      batch.update(document.ref, {
        status: 'declined',
        // Not the employer's choice, so it is undone if the job opens again.
        autoDeclined: true,
        declinedAt: FieldValue.serverTimestamp(),
      });
    }
  }
  await batch.commit();
}

async function restoreAutoDeclinedApplications(jobId, title) {
  const snapshot = await db
    .collection('applications')
    .where('jobId', '==', jobId)
    .where('status', '==', 'declined')
    .where('autoDeclined', '==', true)
    .get();
  const batch = db.batch();
  for (const application of snapshot.docs) {
    batch.update(application.ref, {
      status: 'pending',
      autoDeclined: FieldValue.delete(),
      declinedAt: FieldValue.delete(),
    });
  }
  await batch.commit();
  await Promise.all(
    snapshot.docs.map((application) =>
      sendNotificationToUser(
        application.data().workerId,
        'A job is open again',
        `"${title || 'A job you applied for'}" is open again, and your application is back in.`,
        { type: 'job_reopened', jobId },
      ),
    ),
  );
}

async function finalizeHiring({ jobId, applicationId, transactionId, receipt }) {
  const jobRef = db.collection('jobs').doc(jobId);
  const applicationRef = db.collection('applications').doc(applicationId);
  const transactionRef = db.collection('transactions').doc(transactionId);

  const result = await db.runTransaction(async (transaction) => {
    const [jobSnapshot, applicationSnapshot, paymentSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(applicationRef),
      transaction.get(transactionRef),
    ]);
    const payment = paymentSnapshot.data();
    const job = jobSnapshot.data() || {};
    const application = applicationSnapshot.data() || {};

    if (SETTLED_PAYMENT_STATUSES.includes(payment.status)) {
      // checkHirePayment can settle first, and only the callback has the receipt.
      if (receipt && !payment.mpesaReceiptNumber) {
        transaction.update(transactionRef, { mpesaReceiptNumber: receipt });
      }
      return { alreadyFinalized: true };
    }
    const isCurrentPayment =
      job.status === 'payment_pending' && job.pendingTransactionId === transactionId;
    // A payment we gave up on can still succeed. Honour it if nothing changed.
    const canStillHire = job.status === 'open' && application.status === 'pending';
    if (!isCurrentPayment && !canStillHire) {
      flagPaymentForReview(
        transaction,
        transactionRef,
        payment,
        {
          message:
            'Payment received, but the job was no longer available for hiring. Refund needed.',
          receipt,
          receivedAmount: payment.amount,
        },
      );
      return { alreadyFinalized: true };
    }

    transaction.update(jobRef, {
      status: 'hired',
      paymentStatus: 'escrowed',
      hiredWorkerId: application.workerId,
      hiredWorkerName: application.workerName || 'Worker',
      hiredApplicationId: applicationId,
      hiredAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      employerPaysKES: payment.amount,
      workerEarnsKES: payment.workerEarns,
      platformFeeKES: payment.platformFee,
      pendingWorkerId: FieldValue.delete(),
      pendingTransactionId: FieldValue.delete(),
    });
    transaction.update(applicationRef, {
      status: 'accepted',
      acceptedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(
      transactionRef,
      {
        status: 'escrowed',
        mpesaReceiptNumber: receipt || null,
        completedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );

    const chatRef = db
      .collection('chats')
      .doc(`${jobId}_${application.workerId}`);
    transaction.set(
      chatRef,
      {
        jobId,
        employerId: job.employerId,
        workerId: application.workerId,
        participantIds: [job.employerId, application.workerId],
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    return {
      employerId: job.employerId,
      workerId: application.workerId,
      job,
      alreadyFinalized: false,
    };
  });

  if (!result.alreadyFinalized) {
    await declineOtherApplications(jobId, applicationId);
    await sendNotificationToUser(
      result.workerId,
      'Umechaguliwa!',
      `Umechaguliwa kwa kazi ya ${result.job.title || 'Kazi'}.`,
      { type: 'KAZI_HIRED', jobId },
    );
  }
  return result;
}

async function revertFailedHiring(transactionData, resultDescription) {
  const jobRef = db.collection('jobs').doc(transactionData.jobId);
  const applicationRef = db
    .collection('applications')
    .doc(transactionData.applicationId);
  const transactionRef = db.collection('transactions').doc(transactionData.id);
  await db.runTransaction(async (transaction) => {
    const [jobSnapshot, paymentSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(transactionRef),
    ]);
    if (paymentSnapshot.data()?.status !== 'pending') return;
    const job = jobSnapshot.data();
    if (
      job?.status === 'payment_pending' &&
      job.pendingTransactionId === transactionData.id
    ) {
      transaction.update(jobRef, {
        status: 'open',
        paymentStatus: 'failed',
        pendingWorkerId: FieldValue.delete(),
        pendingTransactionId: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.update(applicationRef, { status: 'pending' });
    }
    transaction.set(
      transactionRef,
      {
        status: 'failed',
        failureReason: resultDescription || 'M-Pesa payment failed.',
        completedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });
}

exports.initiateSTKPush = onCall(STK_SECRETS, async ({ data, auth }) => {
  const employerId = requireAuth(auth);
  const { jobId, applicationId, workerId } = data || {};
  if (!jobId || !applicationId || !workerId) {
    throw new HttpsError(
      'invalid-argument',
      'jobId, applicationId and workerId are required.',
    );
  }

  const jobRef = db.collection('jobs').doc(jobId);
  const applicationRef = db.collection('applications').doc(applicationId);
  const paymentRef = db.collection('transactions').doc();
  const phone = normalizePhone(data.phone);

  const payment = await db.runTransaction(async (transaction) => {
    const [jobSnapshot, applicationSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(applicationRef),
    ]);
    if (!jobSnapshot.exists || !applicationSnapshot.exists) {
      throw new HttpsError('not-found', 'Job or application not found.');
    }
    const job = jobSnapshot.data();
    const application = applicationSnapshot.data();
    if (job.employerId !== employerId) {
      throw new HttpsError('permission-denied', 'You do not own this job.');
    }
    if (job.status !== 'open') {
      throw new HttpsError(
        'failed-precondition',
        'This job is not open for hiring.',
      );
    }
    if (application.jobId !== jobId || application.workerId !== workerId) {
      throw new HttpsError('invalid-argument', 'Application mismatch.');
    }
    if (application.status !== 'pending') {
      throw new HttpsError(
        'failed-precondition',
        'This application is no longer pending.',
      );
    }

    const { amount, workerEarns, platformFee } = jobAmounts(job);

    transaction.update(jobRef, {
      status: 'payment_pending',
      paymentStatus: 'pending',
      pendingWorkerId: workerId,
      pendingTransactionId: paymentRef.id,
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(applicationRef, { status: 'payment_pending' });
    transaction.set(paymentRef, {
      userId: employerId,
      employerId,
      workerId,
      jobId,
      applicationId,
      type: 'job_payment',
      amount,
      workerEarns,
      platformFee,
      phone,
      status: 'pending',
      ...(isMockPayments() ? { isDemo: true } : {}),
      createdAt: FieldValue.serverTimestamp(),
    });
    return { amount };
  });

  if (isMockPayments()) {
    await finalizeHiring({
      jobId,
      applicationId,
      transactionId: paymentRef.id,
      receipt: `MOCK-${Date.now()}`,
    });
    return { status: 'mock_completed', transactionId: paymentRef.id };
  }

  try {
    await sendStkPush({
      paymentRef,
      amount: payment.amount,
      phone,
      reference: `KAZI-${jobId.substring(0, 12)}`,
      description: 'Kazi job escrow',
    });
    return { status: 'pending', transactionId: paymentRef.id };
  } catch (error) {
    logger.error('STK push failed', error.response?.data || error.message);
    await revertFailedHiring(
      { id: paymentRef.id, jobId, applicationId },
      error.response?.data?.errorMessage || error.message,
    );
    if (error instanceof HttpsError) throw error;
    throw new HttpsError(
      'internal',
      error.response?.data?.errorMessage || 'M-Pesa request failed.',
    );
  }
});

// Lets the employer's app settle a payment whose callback is late or lost.
const UNCONFIRMED_PAYMENT_TTL_MS = 10 * 60 * 1000;

exports.checkHirePayment = onCall(STK_SECRETS, async ({ data, auth }) => {
  const employerId = requireAuth(auth);
  const transactionId = data?.transactionId;
  if (typeof transactionId !== 'string' || !/^[\w-]+$/.test(transactionId)) {
    throw new HttpsError('invalid-argument', 'transactionId is required.');
  }
  const paymentRef = db.collection('transactions').doc(transactionId);
  const payment = (await paymentRef.get()).data();
  if (!payment || payment.type !== 'job_payment' || payment.employerId !== employerId) {
    throw new HttpsError('not-found', 'Payment not found.');
  }
  if (payment.status !== 'pending') return { status: payment.status };

  if (!payment.checkoutRequestId) {
    // We never learned whether M-Pesa accepted this one, so it cannot be queried.
    const age = Date.now() - (payment.createdAt?.toMillis?.() ?? Date.now());
    if (age > UNCONFIRMED_PAYMENT_TTL_MS) {
      await settlePayment({ ...payment, id: transactionId }, {
        success: false,
        reason: 'M-Pesa did not confirm this payment.',
      });
    }
  } else {
    let result;
    try {
      const accessToken = await getAccessToken();
      const time = timestamp();
      const response = await axios.post(
        `${mpesaBaseUrl()}/mpesa/stkpushquery/v1/query`,
        {
          BusinessShortCode: process.env.MPESA_SHORTCODE,
          Password: stkPassword(time),
          Timestamp: time,
          CheckoutRequestID: payment.checkoutRequestId,
        },
        { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 20000 },
      );
      result = response.data;
    } catch (error) {
      // Daraja answers with an HTTP error while the prompt is still open.
      logger.info('STK query has no result yet', {
        transactionId,
        error: error.response?.data?.errorMessage || error.message,
      });
    }
    const resultCode = String(result?.ResultCode ?? '');
    const isFinal = /^\d+$/.test(resultCode) && resultCode !== '4999';
    if (isFinal) {
      await settlePayment({ ...payment, id: transactionId }, {
        success: resultCode === '0',
        reason: result.ResultDesc,
      });
    }
  }
  return { status: (await paymentRef.get()).data().status };
});

exports.mockHireApplicant = onCall(async ({ data, auth }) => {
  const employerId = requireAuth(auth);
  // This path escrows a job without charging anyone, so it must never run live.
  if (!isMockPayments()) {
    throw new HttpsError(
      'failed-precondition',
      'Demo payments are disabled.',
    );
  }
  const { jobId, applicationId, workerId } = data || {};
  if (!jobId || !applicationId || !workerId) {
    throw new HttpsError(
      'invalid-argument',
      'jobId, applicationId and workerId are required.',
    );
  }

  const jobRef = db.collection('jobs').doc(jobId);
  const applicationRef = db.collection('applications').doc(applicationId);
  const paymentRef = db.collection('transactions').doc();
  const phone = normalizePhone(data.phone);

  await db.runTransaction(async (transaction) => {
    const [jobSnapshot, applicationSnapshot] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(applicationRef),
    ]);
    if (!jobSnapshot.exists || !applicationSnapshot.exists) {
      throw new HttpsError(
        'not-found',
        'Job or application not found.',
      );
    }
    const job = jobSnapshot.data();
    const application = applicationSnapshot.data();
    if (job.employerId !== employerId) {
      throw new HttpsError(
        'permission-denied',
        'You do not own this job.',
      );
    }
    if (job.status !== 'open') {
      throw new HttpsError(
        'failed-precondition',
        'This job is not open for hiring.',
      );
    }
    if (application.jobId !== jobId || application.workerId !== workerId) {
      throw new HttpsError(
        'invalid-argument',
        'Application mismatch.',
      );
    }
    if (application.status !== 'pending') {
      throw new HttpsError(
        'failed-precondition',
        'This application is no longer pending.',
      );
    }

    const { amount, workerEarns, platformFee } = jobAmounts(job);

    transaction.update(jobRef, {
      status: 'hired',
      paymentStatus: 'escrowed',
      hiredWorkerId: workerId,
      hiredWorkerName: application.workerName || 'Worker',
      hiredApplicationId: applicationId,
      hiredAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(applicationRef, {
      status: 'accepted',
      acceptedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(paymentRef, {
      userId: employerId,
      employerId,
      workerId,
      jobId,
      applicationId,
      type: 'job_payment',
      amount,
      workerEarns,
      platformFee,
      phone,
      status: 'escrowed',
      mpesaReceiptNumber: `DEMO-${Date.now()}`,
      completedAt: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
      isDemo: true,
    });
    transaction.set(
      db.collection('chats').doc(`${jobId}_${workerId}`),
      {
        jobId,
        employerId,
        workerId,
        participantIds: [employerId, workerId],
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  });

  await declineOtherApplications(jobId, applicationId);
  const jobDoc = await jobRef.get();
  const jobData = jobDoc.data();
  await sendNotificationToUser(
    workerId,
    'Umechaguliwa! (Demo)',
    `Umechaguliwa kwa kazi ya ${jobData?.title || 'Kazi'}.`,
    { type: 'KAZI_HIRED', jobId, demo: true },
  );

  return {
    status: 'mock_completed',
    transactionId: paymentRef.id,
    demo: true,
    message: 'Demo payment processed. No real money was charged.',
  };
});

async function settlePayment(payment, { success, receipt, reason }) {
  if (success && payment.type === 'job_payment') {
    await finalizeHiring({
      jobId: payment.jobId,
      applicationId: payment.applicationId,
      transactionId: payment.id,
      receipt,
    });
  } else if (success) {
    await finalizeBoost(payment, receipt);
  } else if (payment.type === 'job_payment') {
    await revertFailedHiring(payment, reason);
  } else {
    const paymentRef = db.collection('transactions').doc(payment.id);
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(paymentRef)).data();
      if (current?.status !== 'pending') return;
      transaction.update(paymentRef, {
        status: 'failed',
        failureReason: reason || 'M-Pesa payment failed.',
        completedAt: FieldValue.serverTimestamp(),
      });
    });
  }
}

exports.mpesaCallback = onRequest(async (req, res) => {
  try {
    const payment = await verifiedCallbackPayment(req, ['job_payment', 'boost']);
    if (!payment) {
      logger.warn('Rejected unverified STK callback');
      res.status(403).json({ ResultCode: 1, ResultDesc: 'Forbidden' });
      return;
    }
    const callback = req.body?.Body?.stkCallback;
    const resultCode = Number(callback?.ResultCode ?? NaN);
    if (
      !callback?.CheckoutRequestID ||
      !Number.isInteger(resultCode) ||
      (payment.checkoutRequestId &&
        payment.checkoutRequestId !== callback.CheckoutRequestID)
    ) {
      res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback' });
      return;
    }
    const metadata = callback.CallbackMetadata?.Item || [];
    const valueOf = (name) => metadata.find((item) => item.Name === name)?.Value;
    const receipt = valueOf('MpesaReceiptNumber');

    if (resultCode === 0 && Number(valueOf('Amount')) !== payment.amount) {
      const paymentRef = db.collection('transactions').doc(payment.id);
      await db.runTransaction(async (transaction) => {
        const current = (await transaction.get(paymentRef)).data();
        if (!['pending', 'failed'].includes(current.status)) return;
        flagPaymentForReview(
          transaction,
          paymentRef,
          payment,
          {
            message: `M-Pesa reported KES ${valueOf('Amount')} but KES ${payment.amount} was expected.`,
            receipt,
            receivedAmount: Number(valueOf('Amount')),
          },
        );
      });
    } else {
      await settlePayment(payment, {
        success: resultCode === 0,
        receipt,
        reason: callback.ResultDesc,
      });
    }
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    logger.error('M-Pesa callback failed', error);
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted with internal error' });
  }
});

function distanceKm(first, second) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const earthRadius = 6371;
  const deltaLat = radians(second.latitude - first.latitude);
  const deltaLng = radians(second.longitude - first.longitude);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(radians(first.latitude)) *
      Math.cos(radians(second.latitude)) *
      Math.sin(deltaLng / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Jobs only hold their neighborhood's centre. The exact pin is private, and jobs
// posted before pins existed may not have one.
async function getWorkSite(jobId, job, getDocument = (ref) => ref.get()) {
  const snapshot = await getDocument(db.collection('jobLocations').doc(jobId));
  const pin = snapshot.data()?.location;
  return {
    location: pin || job.location,
    hint: pin
      ? ''
      : ' The employer has not added the exact location yet. Ask them to add it on the job page.',
  };
}

exports.recordCheckIn = onCall(async ({ data, auth }) => {
  const workerId = requireAuth(auth);
  const { jobId, latitude, longitude } = data || {};
  const userLocation = { latitude: Number(latitude), longitude: Number(longitude) };
  if (!jobId || !Number.isFinite(userLocation.latitude) || !Number.isFinite(userLocation.longitude)) {
    throw new HttpsError('invalid-argument', 'Valid location is required.');
  }

  const jobRef = db.collection('jobs').doc(jobId);
  const checkinRef = db.collection('checkins').doc();
  const result = await db.runTransaction(async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    if (!jobSnapshot.exists) {
      throw new HttpsError('not-found', 'Job not found.');
    }
    const job = jobSnapshot.data();
    if (job.status !== 'hired' || job.hiredWorkerId !== workerId) {
      throw new HttpsError(
        'permission-denied',
        'You are not the hired worker for this job.',
      );
    }
    if (job.paymentStatus === 'frozen') {
      throw new HttpsError(
        'failed-precondition',
        'This job has an open dispute. Wait for the Kazi team to decide.',
      );
    }
    if (job.workStatus === 'in_progress') {
      return {
        employerId: job.employerId,
        title: job.title,
        alreadyCheckedIn: true,
      };
    }
    const site = await getWorkSite(jobId, job, (ref) => transaction.get(ref));
    const proximity = distanceKm(userLocation, site.location);
    if (proximity > 0.6) {
      throw new HttpsError(
        'failed-precondition',
        `You are ${(proximity * 1000).toFixed(0)} metres from the job location.${site.hint}`,
      );
    }

    const applicationRef = db
      .collection('applications')
      .doc(job.hiredApplicationId || `${jobId}_${workerId}`);
    transaction.set(
      applicationRef,
      {
        status: 'in_progress',
        checkInTime: FieldValue.serverTimestamp(),
        checkInLocation: new GeoPoint(
          userLocation.latitude,
          userLocation.longitude,
        ),
      },
      { merge: true },
    );
    transaction.update(jobRef, {
      workStatus: 'in_progress',
      checkInTime: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(checkinRef, {
      jobId,
      workerId,
      type: 'check_in',
      location: new GeoPoint(
        userLocation.latitude,
        userLocation.longitude,
      ),
      timestamp: FieldValue.serverTimestamp(),
    });
    return {
      employerId: job.employerId,
      title: job.title,
      alreadyCheckedIn: false,
    };
  });

  if (!result.alreadyCheckedIn) {
    await sendNotificationToUser(
      result.employerId,
      'Worker checked in',
      `Work has started for ${result.title || 'your job'}.`,
      { type: 'checkin', jobId },
    );
  }
  return { status: 'in_progress' };
});

// `alsoWrite` saves more in the same transaction, but only if the worker is paid now.
async function releaseJobPayment(jobId, actorId, { allowFrozen = false, alsoWrite } = {}) {
  const jobRef = db.collection('jobs').doc(jobId);
  const earningRef = db.collection('transactions').doc(`earning_${jobId}`);
  return db.runTransaction(async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    if (!jobSnapshot.exists) {
      throw new HttpsError('not-found', 'Job not found.');
    }
    const job = jobSnapshot.data();
    if (![job.hiredWorkerId, job.employerId].includes(actorId)) {
      throw new HttpsError('permission-denied', 'Not a job participant.');
    }
    const earningSnapshot = await transaction.get(earningRef);
    if (earningSnapshot.exists) {
      // Resolving a dispute resets paymentStatus, so check the ledger instead.
      if (job.paymentStatus !== 'released') {
        transaction.update(jobRef, { paymentStatus: 'released' });
      }
      return { amount: Number(earningSnapshot.data().amount), alreadyReleased: true, job };
    }
    if (job.paymentStatus === 'frozen' && !allowFrozen) {
      throw new HttpsError(
        'failed-precondition',
        'This job has an open dispute. Wait for the Kazi team to decide.',
      );
    }
    if (job.paymentStatus !== 'escrowed' && !(allowFrozen && job.paymentStatus === 'frozen')) {
      throw new HttpsError(
        'failed-precondition',
        'Job payment is not held in escrow.',
      );
    }

    const workerId = job.hiredWorkerId;
    const paymentsSnapshot = await transaction.get(
      db
        .collection('transactions')
        .where('jobId', '==', jobId)
        .where('type', '==', 'job_payment')
        .where('status', 'in', ['escrowed', 'frozen']),
    );
    const payment = paymentsSnapshot.docs[0]?.data();
    if (!payment || payment.workerId !== workerId) {
      throw new HttpsError(
        'failed-precondition',
        'No payment was received for this job.',
      );
    }
    const isDemo = isDemoPayment(payment);
    if (isDemo && !isMockPayments()) {
      throw new HttpsError(
        'failed-precondition',
        'This job was hired with a demo payment, so there is no money to release.',
      );
    }
    // Never credit more than the employer actually paid.
    const amount = Math.min(Number(payment.workerEarns), Number(payment.amount));
    const walletRef = db.collection('wallets').doc(workerId);
    const userRef = db.collection('users').doc(workerId);
    const walletSnapshot = await transaction.get(walletRef);
    const currentBalance = Number(walletSnapshot.data()?.balanceKES || 0);
    const totalEarned = Number(walletSnapshot.data()?.totalEarnedKES || 0);

    alsoWrite?.(transaction);
    transaction.set(
      walletRef,
      {
        userId: workerId,
        balanceKES: currentBalance + amount,
        totalEarnedKES: totalEarned + amount,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    transaction.set(earningRef, {
      userId: workerId,
      employerId: job.employerId,
      workerId,
      jobId,
      type: 'earning',
      amount,
      description: `Payment for ${job.title || 'job'}`,
      status: 'completed',
      ...(isDemo ? { isDemo: true } : {}),
      createdAt: FieldValue.serverTimestamp(),
    });
    transaction.update(paymentsSnapshot.docs[0].ref, {
      status: 'released',
      releasedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(jobRef, {
      status: 'completed',
      workStatus: 'completed',
      paymentStatus: 'released',
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(
      userRef,
      { totalJobsCompleted: FieldValue.increment(1) },
      { merge: true },
    );
    if (job.hiredApplicationId) {
      transaction.set(
        db.collection('applications').doc(job.hiredApplicationId),
        {
          status: 'completed',
          completedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
    }
    return { amount, alreadyReleased: false, job };
  });
}

exports.recordCheckOut = onCall(async ({ data, auth }) => {
  const workerId = requireAuth(auth);
  const { jobId, latitude, longitude } = data || {};
  const userLocation = { latitude: Number(latitude), longitude: Number(longitude) };
  if (
    !jobId ||
    !Number.isFinite(userLocation.latitude) ||
    !Number.isFinite(userLocation.longitude)
  ) {
    throw new HttpsError(
      'invalid-argument',
      'jobId and a valid location are required.',
    );
  }
  const jobRef = db.collection('jobs').doc(jobId);
  const checkinRef = db.collection('checkins').doc();

  const jobSnapshot = await jobRef.get();
  if (!jobSnapshot.exists || jobSnapshot.data().hiredWorkerId !== workerId) {
    throw new HttpsError('permission-denied', 'Not the hired worker.');
  }
  if (jobSnapshot.data().workStatus !== 'in_progress') {
    throw new HttpsError(
      'failed-precondition',
      'Check in before checking out.',
    );
  }
  const job = jobSnapshot.data();
  const site = await getWorkSite(jobId, job);
  if (distanceKm(userLocation, site.location) > 0.8) {
    throw new HttpsError(
      'failed-precondition',
      'You are too far from the job location to check out.',
    );
  }

  const released = await releaseJobPayment(jobId, workerId, {
    alsoWrite: (transaction) =>
      transaction.set(checkinRef, {
        jobId,
        workerId,
        type: 'check_out',
        location: new GeoPoint(userLocation.latitude, userLocation.longitude),
        timestamp: FieldValue.serverTimestamp(),
      }),
  });
  if (released.alreadyReleased) return { status: 'completed', amount: released.amount };
  await sendNotificationToUser(
    job.employerId,
    'Job completed',
    `${job.title || 'The job'} has been completed.`,
    { type: 'job_completed', jobId },
  );
  await sendNotificationToUser(
    workerId,
    'Payment released',
    `KES ${released.amount.toFixed(0)} has been added to your Kazi wallet.`,
    { type: 'KAZI_PAYMENT', jobId },
  );
  return { status: 'completed', amount: released.amount };
});

exports.processJobPayment = onCall(async ({ data, auth }) => {
  const userId = requireAuth(auth);
  const { jobId } = data || {};
  if (!jobId) {
    throw new HttpsError('invalid-argument', 'jobId is required.');
  }
  const jobSnapshot = await db.collection('jobs').doc(jobId).get();
  if (!jobSnapshot.exists) {
    throw new HttpsError('not-found', 'Job not found.');
  }
  const job = jobSnapshot.data();
  if (job.employerId !== userId) {
    throw new HttpsError(
      'permission-denied',
      'Only the employer can manually release this payment.',
    );
  }
  if (job.workStatus !== 'in_progress') {
    throw new HttpsError(
      'failed-precondition',
      'Work must be in progress before payment can be released.',
    );
  }
  const result = await releaseJobPayment(jobId, userId);
  return { status: 'released', amount: result.amount };
});

const MIN_WITHDRAWAL_KES = 50;

exports.initiateB2CPayout = onCall(B2C_SECRETS, async ({ data, auth }) => {
  const workerId = requireAuth(auth);
  const amount = Math.round(Number(data?.amount || 0));
  const phone = normalizePhone(data?.phone);
  if (amount < MIN_WITHDRAWAL_KES) {
    throw new HttpsError(
      'invalid-argument',
      `Minimum withdrawal is KES ${MIN_WITHDRAWAL_KES}.`,
    );
  }

  // A suspended user's sign-in can stay valid for up to an hour.
  const worker = (await db.collection('users').doc(workerId).get()).data();
  if (worker?.isSuspended) {
    throw new HttpsError(
      'permission-denied',
      'This account is suspended. Contact Kazi support.',
    );
  }

  const walletRef = db.collection('wallets').doc(workerId);
  const payoutRef = db.collection('transactions').doc();
  await db.runTransaction(async (transaction) => {
    const walletSnapshot = await transaction.get(walletRef);
    const balance = Number(walletSnapshot.data()?.balanceKES || 0);
    if (balance < amount) {
      throw new HttpsError(
        'failed-precondition',
        'Insufficient wallet balance.',
      );
    }
    transaction.set(
      walletRef,
      {
        userId: workerId,
        balanceKES: balance - amount,
        pendingWithdrawal: FieldValue.increment(amount),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    transaction.set(payoutRef, {
      userId: workerId,
      workerId,
      type: 'withdrawal',
      amount,
      phone,
      status: isMockPayments() ? 'completed' : 'processing',
      createdAt: FieldValue.serverTimestamp(),
      ...(isMockPayments()
        ? { completedAt: FieldValue.serverTimestamp(), isDemo: true }
        : {}),
    });
  });

  if (isMockPayments()) {
    await walletRef.set(
      {
        pendingWithdrawal: FieldValue.increment(-amount),
        totalWithdrawnKES: FieldValue.increment(amount),
      },
      { merge: true },
    );
    return { status: 'completed', transactionId: payoutRef.id };
  }

  const required = [
    'MPESA_B2C_SHORTCODE',
    'MPESA_B2C_INITIATOR',
    'MPESA_B2C_SECURITY_CREDENTIAL',
    'MPESA_B2C_RESULT_URL',
    'MPESA_B2C_TIMEOUT_URL',
  ];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    await db.runTransaction(async (transaction) => {
      transaction.set(
        walletRef,
        {
          balanceKES: FieldValue.increment(amount),
          pendingWithdrawal: FieldValue.increment(-amount),
        },
        { merge: true },
      );
      transaction.update(payoutRef, {
        status: 'failed',
        failureReason: `Missing configuration: ${missing.join(', ')}`,
      });
    });
    throw new HttpsError(
      'failed-precondition',
      `B2C is not configured. Missing: ${missing.join(', ')}`,
    );
  }

  let requestSent = false;
  try {
    const token = await getAccessToken();
    const [resultUrl, timeoutUrl] = await createCallbackUrls(payoutRef, [
      process.env.MPESA_B2C_RESULT_URL,
      process.env.MPESA_B2C_TIMEOUT_URL,
    ]);
    requestSent = true;
    const response = await axios.post(
      `${mpesaBaseUrl()}/mpesa/b2c/v1/paymentrequest`,
      {
        InitiatorName: process.env.MPESA_B2C_INITIATOR,
        SecurityCredential: process.env.MPESA_B2C_SECURITY_CREDENTIAL,
        CommandID: 'BusinessPayment',
        Amount: amount,
        PartyA: process.env.MPESA_B2C_SHORTCODE,
        PartyB: phone,
        Remarks: 'Kazi wallet withdrawal',
        QueueTimeOutURL: timeoutUrl,
        ResultURL: resultUrl,
        Occasion: `KAZI-${workerId.substring(0, 8)}`,
      },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 30000 },
    );
    await payoutRef.set(
      {
        conversationId: response.data.ConversationID,
        originatorConversationId: response.data.OriginatorConversationID,
      },
      { merge: true },
    );
    return {
      status: 'processing',
      transactionId: payoutRef.id,
      conversationId: response.data.ConversationID,
    };
  } catch (error) {
    if (requestSent && !wasRejectedByMpesa(error)) {
      // The payout may have gone through. Refunding now could pay twice, so wait
      // for the result callback.
      logger.error('B2C outcome unknown', {
        transactionId: payoutRef.id,
        error: error.message,
      });
      return { status: 'processing', transactionId: payoutRef.id };
    }
    await db.runTransaction(async (transaction) => {
      transaction.set(
        walletRef,
        {
          balanceKES: FieldValue.increment(amount),
          pendingWithdrawal: FieldValue.increment(-amount),
        },
        { merge: true },
      );
      transaction.update(payoutRef, {
        status: 'failed',
        failureReason: error.message,
      });
    });
    throw new HttpsError('internal', 'B2C request failed.');
  }
});

// Closes a withdrawal. A failed one goes back to the user's wallet.
function settleWithdrawal(transaction, payoutRef, payout, success, fields) {
  if (payout.stuckFlaggedAt) {
    transaction.set(
      withdrawalAlert(payoutRef.id),
      { status: 'resolved', resolvedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  }
  transaction.update(payoutRef, {
    ...fields,
    status: success ? 'completed' : 'failed',
    completedAt: FieldValue.serverTimestamp(),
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

async function completeB2C(req, res, isTimeout) {
  const verified = await verifiedCallbackPayment(req, ['withdrawal']);
  if (!verified) {
    logger.warn('Rejected unverified B2C callback');
    res.status(403).json({ ResultCode: 1, ResultDesc: 'Forbidden' });
    return;
  }
  const body = req.body?.Result || req.body || {};
  if (
    (!isTimeout && !Number.isInteger(Number(body.ResultCode ?? NaN))) ||
    (verified.conversationId &&
      body.ConversationID &&
      verified.conversationId !== body.ConversationID)
  ) {
    res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback' });
    return;
  }

  const payoutRef = db.collection('transactions').doc(verified.id);
  const success = !isTimeout && Number(body.ResultCode) === 0;
  await db.runTransaction(async (transaction) => {
    const currentSnapshot = await transaction.get(payoutRef);
    if (!currentSnapshot.exists) return;
    const payout = currentSnapshot.data();
    if (['completed', 'failed'].includes(payout.status)) return;

    settleWithdrawal(transaction, payoutRef, payout, success, {
      resultDescription: body.ResultDesc || (isTimeout ? 'Timed out' : 'Failed'),
    });
  });
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
}

// Safaricom normally answers within minutes.
const WITHDRAWAL_STUCK_MS = 30 * 60 * 1000;
const withdrawalAlert = (id) => db.collection('adminAlerts').doc(`withdrawal_${id}`);

// Only raises an alert. Returning the money here could pay it twice, so a person
// checks the M-Pesa portal first.
// Runs in Belgium because Google may not offer Cloud Scheduler in africa-south1.
const STUCK_CHECK = { schedule: 'every 15 minutes', region: 'europe-west1' };
exports.flagStuckWithdrawals = onSchedule(STUCK_CHECK, async () => {
  const processing = await db
    .collection('transactions')
    .where('type', '==', 'withdrawal')
    .where('status', '==', 'processing')
    .get();
  for (const { ref } of processing.docs) {
    await db.runTransaction(async (transaction) => {
      const payout = (await transaction.get(ref)).data();
      const age = Date.now() - (payout?.createdAt?.toMillis?.() ?? Date.now());
      if (payout?.status !== 'processing' || payout.stuckFlaggedAt || age < WITHDRAWAL_STUCK_MS) {
        return;
      }
      transaction.update(ref, { stuckFlaggedAt: FieldValue.serverTimestamp() });
      transaction.set(withdrawalAlert(ref.id), {
        userId: payout.userId || null,
        type: 'withdrawal_stuck',
        message: `Safaricom has not confirmed a withdrawal of KES ${payout.amount}. Check it in the M-Pesa portal.`,
        transactionId: ref.id,
        status: 'open',
        createdAt: FieldValue.serverTimestamp(),
      });
    });
  }
});

exports.mpesaB2CResult = onRequest(async (req, res) => {
  await completeB2C(req, res, false);
});

exports.mpesaB2CTimeout = onRequest(async (req, res) => {
  await completeB2C(req, res, true);
});

const BOOST_TIERS = {
  Basic: { amount: 50, milliseconds: 6 * 60 * 60 * 1000 },
  Standard: { amount: 100, milliseconds: 24 * 60 * 60 * 1000 },
  Premium: { amount: 200, milliseconds: 3 * 24 * 60 * 60 * 1000 },
};

async function finalizeBoost(payment, receipt) {
  const tierConfig = BOOST_TIERS[payment.tier];
  if (!tierConfig) throw new Error('Invalid boost tier.');
  const paymentRef = db.collection('transactions').doc(payment.id);
  const activated = await db.runTransaction(async (transaction) => {
    const paymentSnapshot = await transaction.get(paymentRef);
    const current = paymentSnapshot.data()?.status;
    if (current === 'completed' || SETTLED_PAYMENT_STATUSES.includes(current)) {
      return false;
    }
    transaction.update(db.collection('jobs').doc(payment.jobId), {
      isBoosted: true,
      boostTier: payment.tier,
      boostExpiresAt: Timestamp.fromDate(
        new Date(Date.now() + tierConfig.milliseconds),
      ),
      boostedAt: FieldValue.serverTimestamp(),
      boostAmountKES: payment.amount,
    });
    transaction.set(
      paymentRef,
      {
        status: 'completed',
        mpesaReceiptNumber: receipt || null,
        completedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    return true;
  });

  if (!activated) return;

  if (payment.tier === 'Premium') {
    const jobSnapshot = await db.collection('jobs').doc(payment.jobId).get();
    const job = jobSnapshot.data();
    const workers = await db
      .collection('users')
      .where('role', '==', 'jobseeker')
      .limit(500)
      .get();
    const tokens = workers.docs
      .map((doc) => doc.data())
      .filter((worker) =>
        worker.fcmToken && worker.notificationSettings?.newJobs !== false,
      )
      .map((worker) => worker.fcmToken);
    if (tokens.length > 0) {
      await messaging.sendEachForMulticast({
        tokens,
        notification: {
          title: 'Urgent Job!',
          body: `${job.title} — ${job.neighborhood} — KES ${job.salaryKES}`,
        },
        data: { type: 'KAZI_NEW_JOB', jobId: payment.jobId },
      });
    }
  }
}

exports.initiateBoostPayment = onCall(STK_SECRETS, async ({ data, auth }) => {
  const employerId = requireAuth(auth);
  const { jobId, tier } = data || {};
  const config = BOOST_TIERS[tier];
  if (!jobId || !config) {
    throw new HttpsError('invalid-argument', 'Invalid job or boost tier.');
  }
  const jobSnapshot = await db.collection('jobs').doc(jobId).get();
  if (!jobSnapshot.exists) {
    throw new HttpsError('not-found', 'Job not found.');
  }
  const job = jobSnapshot.data();
  if (job.employerId !== employerId) {
    throw new HttpsError('permission-denied', 'You do not own this job.');
  }
  if (job.status !== 'open') {
    throw new HttpsError('failed-precondition', 'Only open jobs can be boosted.');
  }
  const userSnapshot = await db.collection('users').doc(employerId).get();
  const phone = normalizePhone(data.phone || userSnapshot.data()?.phone);
  const paymentRef = db.collection('transactions').doc();
  const payment = {
    id: paymentRef.id,
    userId: employerId,
    employerId,
    jobId,
    type: 'boost',
    tier,
    amount: config.amount,
    phone,
    status: 'pending',
    ...(isMockPayments() ? { isDemo: true } : {}),
    createdAt: FieldValue.serverTimestamp(),
  };
  await paymentRef.set(payment);

  if (isMockPayments()) {
    await finalizeBoost(payment, `MOCK-${Date.now()}`);
    return { status: 'mock_completed', transactionId: paymentRef.id };
  }

  try {
    await sendStkPush({
      paymentRef,
      amount: config.amount,
      phone,
      reference: `BOOST-${jobId.substring(0, 12)}`,
      description: `Kazi ${tier} boost`,
    });
    return { status: 'pending', transactionId: paymentRef.id };
  } catch (error) {
    await paymentRef.set(
      { status: 'failed', failureReason: error.message },
      { merge: true },
    );
    throw new HttpsError('internal', 'Boost payment request failed.');
  }
});

exports.sendNotification = onCall(async ({ data, auth }) => {
  const callerId = requireAuth(auth);
  const { userId, title, message, type, jobId } = data || {};
  if (!userId || !message) {
    throw new HttpsError('invalid-argument', 'userId and message are required.');
  }
  if (jobId) {
    const job = (await db.collection('jobs').doc(jobId).get()).data();
    if (!job || ![job.employerId, job.hiredWorkerId].includes(callerId)) {
      throw new HttpsError('permission-denied', 'Not a job participant.');
    }
    if (![job.employerId, job.hiredWorkerId].includes(userId)) {
      throw new HttpsError('permission-denied', 'Invalid notification recipient.');
    }
  } else if (callerId !== userId && !isAdmin(auth)) {
    throw new HttpsError('permission-denied', 'Not allowed.');
  }
  await sendNotificationToUser(
    userId,
    title || 'Kazi',
    message,
    { type: type || 'general', ...(jobId ? { jobId } : {}) },
  );
  return { success: true };
});

exports.sendBulkNotification = onCall(async ({ data, auth }) => {
  requireAdmin(auth);
  const tokens = Array.isArray(data?.tokens) ? data.tokens.slice(0, 500) : [];
  if (tokens.length === 0) return { successCount: 0, failureCount: 0 };
  const response = await messaging.sendEachForMulticast({
    tokens,
    notification: { title: data.title || 'Kazi', body: data.body || '' },
    data: Object.fromEntries(
      Object.entries(data.data || {}).map(([key, value]) => [key, String(value)]),
    ),
  });
  return { successCount: response.successCount, failureCount: response.failureCount };
});

exports.alertAdmin = onCall(async ({ data, auth }) => {
  const userId = requireAuth(auth);
  const alertRef = await db.collection('adminAlerts').add({
    userId,
    type: data?.type || 'general',
    message: data?.message || '',
    jobId: data?.jobId || null,
    disputeId: data?.disputeId || null,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });
  return { alertId: alertRef.id };
});

exports.notifyNearbyJobSeekers = onDocumentCreated('jobs/{jobId}', async ({ data: snapshot, params }) => {
  const job = snapshot.data();
  if (job.status !== 'open') return null;
  const workers = await db
    .collection('users')
    .where('role', '==', 'jobseeker')
    .where('isAvailable', '==', true)
    .limit(500)
    .get();
  const jobLocation = job.location;
  const tokens = workers.docs
    .map((document) => document.data())
    .filter((worker) => {
      if (!worker.fcmToken) return false;
      if (worker.enableJobAlerts === false) return false;
      if (worker.notificationSettings?.newJobs === false) return false;
      if (!jobLocation) return false;

      const maxRadius = Number(worker.preferredRadiusKm || 10.0);

      // Neighborhood matching fallback or GPS distance matching
      if (
        worker.neighborhood &&
        job.neighborhood &&
        worker.neighborhood.toLowerCase().trim() === job.neighborhood.toLowerCase().trim()
      ) {
        return true;
      }

      const latitude = Number(worker.lat);
      const longitude = Number(worker.lng);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;

      return distanceKm(
        { latitude, longitude },
        { latitude: jobLocation.latitude, longitude: jobLocation.longitude },
      ) <= maxRadius;
    })
    .map((worker) => worker.fcmToken);

  if (tokens.length === 0) return null;

  return messaging.sendEachForMulticast({
    tokens,
    notification: {
      title: job.isUrgent ? 'Urgent Job Nearby!' : 'New Job Nearby',
      body: `${job.title} — ${job.neighborhood || 'Nairobi'} — KES ${job.salaryKES}`,
    },
    data: { type: 'KAZI_NEW_JOB', jobId: params.jobId },
  });
});

exports.notifyChatRecipient = onDocumentCreated('chats/{chatId}/messages/{messageId}', async ({ data: snapshot, params }) => {
  const message = snapshot.data();
  const chatSnapshot = await db.collection('chats').doc(params.chatId).get();
  if (!chatSnapshot.exists) return null;
  const chat = chatSnapshot.data();
  if (![chat.employerId, chat.workerId].includes(message.senderId)) return null;
  const recipientId = message.senderId === chat.employerId
    ? chat.workerId
    : chat.employerId;
  const senderSnapshot = await db.collection('users').doc(message.senderId).get();
  const senderName = senderSnapshot.data()?.name || 'Kazi user';
  await sendNotificationToUser(
    recipientId,
    senderName,
    String(message.text || 'New message').substring(0, 160),
    {
      type: 'chat_message',
      chatId: params.chatId,
      jobId: chat.jobId || '',
    },
  );
  return null;
});

exports.getChatPartner = onCall(async ({ data, auth }) => {
  const userId = requireAuth(auth);
  const chatId = data?.chatId;
  if (typeof chatId !== 'string' || !chatId || chatId.includes('/')) {
    throw new HttpsError('invalid-argument', 'chatId is required.');
  }
  const chat = (await db.collection('chats').doc(chatId).get()).data();
  if (!chat || ![chat.employerId, chat.workerId].includes(userId)) {
    throw new HttpsError('permission-denied', 'Not a chat participant.');
  }
  const partnerId = userId === chat.employerId ? chat.workerId : chat.employerId;
  const partner = (await db.collection('users').doc(partnerId).get()).data() || {};
  return { name: partner.name || 'Kazi user', photoUrl: partner.photoUrl || '' };
});

exports.reviewUserVerification = onCall(async ({ data, auth }) => {
  requireAdmin(auth);
  const { userId, approved, rejectionReason } = data || {};
  if (!userId) {
    throw new HttpsError('invalid-argument', 'userId is required.');
  }
  const newStatus = approved ? 'verified' : 'rejected';
  const batch = db.batch();

  const verificationRef = db.collection('identityVerifications').doc(userId);
  batch.set(
    verificationRef,
    {
      status: newStatus,
      reviewedBy: auth.uid,
      reviewedAt: FieldValue.serverTimestamp(),
      ...(rejectionReason ? { rejectionReason } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  const userRef = db.collection('users').doc(userId);
  batch.update(userRef, {
    verificationStatus: newStatus,
    // The Verified badge reads this field.
    isVerified: Boolean(approved),
    updatedAt: FieldValue.serverTimestamp(),
  });

  // Applications copy the badge when they are sent, so update the open ones too.
  const pendingApplications = await db
    .collection('applications')
    .where('workerId', '==', userId)
    .where('status', '==', 'pending')
    .get();
  for (const application of pendingApplications.docs.slice(0, 400)) {
    batch.update(application.ref, { isVerified: Boolean(approved) });
  }
  recordAudit(batch, auth, {
    action: approved ? 'verification_approved' : 'verification_rejected',
    targetType: 'user',
    targetId: userId,
    reason: rejectionReason,
  });

  await batch.commit();

  await sendNotificationToUser(
    userId,
    approved ? 'Identity Verified' : 'Identity Verification Update',
    approved
      ? 'Your identity verification has been approved! You now have a verified profile.'
      : `Your identity verification was not approved. ${rejectionReason || 'Please resubmit with valid documents.'}`,
    { type: 'identity_verification_update', status: newStatus },
  );

  return { success: true, status: newStatus };
});

exports.triggerRatingPrompt = onDocumentUpdated('jobs/{jobId}', async ({ data: change, params }) => {
  const before = change.before.data();
  const after = change.after.data();
  if (before.status === 'completed' || after.status !== 'completed') return null;
  await Promise.all([
    sendNotificationToUser(
      after.employerId,
      'Rate your worker',
      `How was the work on ${after.title || 'your job'}?`,
      { type: 'rating_prompt', jobId: params.jobId },
    ),
    sendNotificationToUser(
      after.hiredWorkerId,
      'Rate your employer',
      `How was your experience on ${after.title || 'this job'}?`,
      { type: 'rating_prompt', jobId: params.jobId },
    ),
  ]);
  return null;
});

// Employers cancel an open job straight from the app, so tell applicants here.
exports.closeCancelledJob = onDocumentUpdated('jobs/{jobId}', async ({ data: change, params }) => {
  const after = change.after.data();
  if (change.before.data().status === 'cancelled' || after.status !== 'cancelled') return null;
  await declineOtherApplications(params.jobId, after.hiredApplicationId);
  return null;
});

exports.fileDispute = onCall(async ({ data, auth }) => {
  const reporterId = requireAuth(auth);
  const {
    jobId,
    applicationId,
    reason,
    reasonLabel,
    description,
    photoUrls,
  } = data || {};
  if (!jobId || !applicationId || !reason) {
    throw new HttpsError(
      'invalid-argument',
      'jobId, applicationId and reason are required.',
    );
  }

  const jobRef = db.collection('jobs').doc(jobId);
  const disputeRef = db.collection('disputes').doc(`${jobId}_${reporterId}`);
  const reportedId = await db.runTransaction(async (transaction) => {
    const [jobSnapshot, applicationSnapshot, existing, payments] = await Promise.all([
      transaction.get(jobRef),
      transaction.get(db.collection('applications').doc(applicationId)),
      transaction.get(disputeRef),
      transaction.get(
        db
          .collection('transactions')
          .where('jobId', '==', jobId)
          .where('type', '==', 'job_payment')
          .where('status', '==', 'escrowed'),
      ),
    ]);
    if (!jobSnapshot.exists || !applicationSnapshot.exists) {
      throw new HttpsError('not-found', 'Job or application not found.');
    }
    const job = jobSnapshot.data();
    const application = applicationSnapshot.data();
    if (application.jobId !== jobId) {
      throw new HttpsError('invalid-argument', 'Application mismatch.');
    }
    // Someone who was not hired must not be able to freeze the payment.
    if (
      application.workerId !== job.hiredWorkerId ||
      ![job.employerId, job.hiredWorkerId].includes(reporterId)
    ) {
      throw new HttpsError(
        'permission-denied',
        'Only the employer and the hired worker can file a dispute.',
      );
    }
    if (existing.exists && ['open', 'investigating'].includes(existing.data().status)) {
      throw new HttpsError(
        'already-exists',
        'You already have an open dispute for this job.',
      );
    }
    const otherId = reporterId === job.employerId ? job.hiredWorkerId : job.employerId;
    transaction.set(disputeRef, {
      jobId,
      applicationId,
      reporterId,
      reportedId: otherId,
      reason,
      reasonLabel: reasonLabel || reason,
      description: String(description || '').substring(0, 1000),
      photoUrls: Array.isArray(photoUrls) ? photoUrls.slice(0, 3) : [],
      status: 'open',
      resolution: '',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(jobRef, {
      ...(job.paymentStatus === 'escrowed' ? { paymentStatus: 'frozen' } : {}),
      disputeStatus: 'open',
      updatedAt: FieldValue.serverTimestamp(),
    });
    for (const payment of payments.docs) {
      transaction.update(payment.ref, { status: 'frozen', disputeId: disputeRef.id });
    }
    return otherId;
  });

  await Promise.all([
    sendNotificationToUser(
      reportedId,
      'Dispute filed',
      'A job dispute has been filed. The Kazi team will review it.',
      { type: 'dispute_filed', jobId, disputeId: disputeRef.id },
    ),
    db.collection('adminAlerts').add({
      userId: reporterId,
      type: 'new_dispute',
      message: `New dispute: ${reasonLabel || reason}`,
      jobId,
      disputeId: disputeRef.id,
      status: 'open',
      createdAt: FieldValue.serverTimestamp(),
    }),
  ]);
  return { disputeId: disputeRef.id, status: 'open' };
});

// Refunds go to the payer's Kazi wallet, and they withdraw to M-Pesa from there.
// Returns the amount added.
function refundToWallet(transaction, paymentRef, payment, amount, description) {
  // No money arrived for a demo payment, so outside demo mode there is none to return.
  const credited = isDemoPayment(payment) && !isMockPayments() ? 0 : amount;
  transaction.update(paymentRef, {
    status: 'refunded',
    refundedAmount: credited,
    refundedAt: FieldValue.serverTimestamp(),
  });
  if (credited > 0) {
    transaction.set(
      db.collection('wallets').doc(payment.userId),
      {
        userId: payment.userId,
        balanceKES: FieldValue.increment(credited),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    transaction.set(db.collection('transactions').doc(`refund_${paymentRef.id}`), {
      userId: payment.userId,
      jobId: payment.jobId || null,
      paymentId: paymentRef.id,
      type: 'refund',
      amount: credited,
      description,
      status: 'completed',
      ...(isDemoPayment(payment) ? { isDemo: true } : {}),
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  return credited;
}

// Reads first, then returns a function that refunds a job's held payment and
// gives back the amount.
async function prepareRefund(transaction, jobId, title) {
  const [earning, payments] = await Promise.all([
    transaction.get(db.collection('transactions').doc(`earning_${jobId}`)),
    transaction.get(
      db
        .collection('transactions')
        .where('jobId', '==', jobId)
        .where('type', '==', 'job_payment')
        .where('status', 'in', ['escrowed', 'frozen']),
    ),
  ]);
  if (earning.exists) {
    throw new HttpsError(
      'failed-precondition',
      'The worker has already been paid for this job.',
    );
  }
  const payment = payments.docs[0];
  if (!payment) {
    throw new HttpsError('failed-precondition', 'There is no held payment to refund.');
  }
  return () =>
    refundToWallet(
      transaction,
      payment.ref,
      payment.data(),
      Number(payment.data().amount),
      `Refund for ${title || 'job'}`,
    );
}

// Before check-in, the employer can cancel a hired job and the worker can leave
// it. Either way the employer gets the full amount back in their wallet.
exports.cancelHiredJob = onCall(async ({ data, auth }) => {
  const userId = requireAuth(auth);
  const jobId = data?.jobId;
  if (typeof jobId !== 'string' || !jobId || jobId.includes('/')) {
    throw new HttpsError('invalid-argument', 'jobId is required.');
  }
  const jobRef = db.collection('jobs').doc(jobId);
  const { job, isEmployer, refundedKES } = await db.runTransaction(async (transaction) => {
    const current = (await transaction.get(jobRef)).data();
    if (!current || ![current.employerId, current.hiredWorkerId].includes(userId)) {
      throw new HttpsError('permission-denied', 'You are not part of this job.');
    }
    if (current.status !== 'hired') {
      throw new HttpsError('failed-precondition', 'This job can no longer be cancelled.');
    }
    if (current.paymentStatus === 'frozen' || current.disputeStatus === 'open') {
      throw new HttpsError(
        'failed-precondition',
        'This job has an open dispute. Wait for the Kazi team to decide.',
      );
    }
    if (current.workStatus === 'in_progress') {
      throw new HttpsError(
        'failed-precondition',
        'Work has already started. File a dispute if something is wrong.',
      );
    }
    const byEmployer = current.employerId === userId;
    const refund = await prepareRefund(transaction, jobId, current.title);
    const amount = refund();
    transaction.update(
      jobRef,
      byEmployer
        ? {
            status: 'cancelled',
            paymentStatus: 'refunded',
            refundedAmountKES: amount,
            updatedAt: FieldValue.serverTimestamp(),
          }
        : {
            status: 'open',
            paymentStatus: 'not_started',
            hiredWorkerId: FieldValue.delete(),
            hiredWorkerName: FieldValue.delete(),
            hiredApplicationId: FieldValue.delete(),
            hiredAt: FieldValue.delete(),
            disputeStatus: FieldValue.delete(),
            updatedAt: FieldValue.serverTimestamp(),
          },
    );
    transaction.update(
      db
        .collection('applications')
        .doc(current.hiredApplicationId || `${jobId}_${current.hiredWorkerId}`),
      { status: byEmployer ? 'cancelled' : 'withdrawn' },
    );
    return { job: current, isEmployer: byEmployer, refundedKES: amount };
  });

  const title = job.title || 'your job';
  if (isEmployer) {
    await sendNotificationToUser(
      job.hiredWorkerId,
      'Job cancelled',
      `The employer cancelled "${title}".`,
      { type: 'job_cancelled', jobId },
    );
  } else {
    await restoreAutoDeclinedApplications(jobId, job.title);
    await sendNotificationToUser(
      job.employerId,
      'Your worker withdrew',
      `"${title}" is open again. KES ${refundedKES.toFixed(0)} is back in your Kazi wallet.`,
      { type: 'job_reopened', jobId },
    );
  }
  return { status: isEmployer ? 'cancelled' : 'reopened', refundedKES };
});

const DISPUTE_OUTCOMES = ['pay_worker', 'refund_employer', 'continue_job'];

exports.resolveDispute = onCall(async ({ data, auth }) => {
  requireAdmin(auth);
  const { disputeId, resolution, releasePayment } = data || {};
  // Older clients only send releasePayment.
  const outcome = data?.outcome || (releasePayment ? 'pay_worker' : 'continue_job');
  if (!disputeId || !resolution || !DISPUTE_OUTCOMES.includes(outcome)) {
    throw new HttpsError(
      'invalid-argument',
      'disputeId, resolution and a valid outcome are required.',
    );
  }
  const dispute = (await db.collection('disputes').doc(disputeId).get()).data();
  if (!dispute) throw new HttpsError('not-found', 'Dispute not found.');
  if (dispute.status === 'resolved') {
    throw new HttpsError('failed-precondition', 'This dispute is already resolved.');
  }
  const { jobId } = dispute;
  // Pay first: if this fails, the dispute stays open and the money stays frozen.
  if (outcome === 'pay_worker') {
    await releaseJobPayment(jobId, dispute.reporterId, { allowFrozen: true });
  }

  const jobRef = db.collection('jobs').doc(jobId);
  await db.runTransaction(async (transaction) => {
    const job = (await transaction.get(jobRef)).data() || {};
    // Both sides can file one, and a single decision settles the job.
    const openDisputes = await transaction.get(
      db
        .collection('disputes')
        .where('jobId', '==', jobId)
        .where('status', 'in', ['open', 'investigating']),
    );
    const jobChanges = { disputeStatus: 'resolved', updatedAt: FieldValue.serverTimestamp() };

    if (outcome === 'refund_employer') {
      const refund = await prepareRefund(transaction, jobId, job.title);
      jobChanges.refundedAmountKES = refund();
      jobChanges.paymentStatus = 'refunded';
      jobChanges.status = 'cancelled';
      if (job.hiredApplicationId) {
        transaction.update(db.collection('applications').doc(job.hiredApplicationId), {
          status: 'cancelled',
        });
      }
    } else if (outcome === 'continue_job' && job.paymentStatus === 'frozen') {
      const frozen = await transaction.get(
        db
          .collection('transactions')
          .where('jobId', '==', jobId)
          .where('type', '==', 'job_payment')
          .where('status', '==', 'frozen'),
      );
      for (const payment of frozen.docs) {
        transaction.update(payment.ref, { status: 'escrowed' });
      }
      jobChanges.paymentStatus = 'escrowed';
    }

    transaction.set(jobRef, jobChanges, { merge: true });
    for (const open of openDisputes.docs) {
      transaction.update(open.ref, {
        status: 'resolved',
        resolution,
        outcome,
        resolvedBy: auth.uid,
        resolvedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    recordAudit(transaction, auth, {
      action: 'dispute_resolved',
      targetType: 'dispute',
      targetId: disputeId,
      reason: resolution,
      details: { outcome, jobId },
    });
  });
  await Promise.all(
    [dispute.reporterId, dispute.reportedId].map((userId) =>
      sendNotificationToUser(userId, 'Dispute resolved', resolution, {
        type: 'dispute_resolved',
        jobId,
        disputeId,
      }),
    ),
  );
  return { status: 'resolved' };
});

async function refreshAverageRating(userId) {
  const ratings = await db
    .collection('ratings')
    .where('revieweeId', '==', userId)
    .get();
  const values = ratings.docs
    .map((document) => Number(document.data().stars || 0))
    .filter((stars) => stars >= 1 && stars <= 5);
  const average = values.length
    ? values.reduce((sum, stars) => sum + stars, 0) / values.length
    : 0;
  await db.collection('users').doc(userId).set(
    { averageRating: Number(average.toFixed(2)), ratingCount: values.length },
    { merge: true },
  );
}

exports.updateAverageRating = onDocumentCreated('ratings/{ratingId}', async ({ data: snapshot }) => {
  await refreshAverageRating(snapshot.data().revieweeId);
  return null;
});

// ===================== Email OTP =====================

const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;

function generateOtpCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getOtpMailer() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  if (!host || !user || !pass) {
    throw new HttpsError(
      'failed-precondition',
      'Email service is not configured. Contact support.',
    );
  }
  return nodemailer.createTransport({
    host,
    port,
    secure: String(process.env.SMTP_SECURE || 'true').toLowerCase() === 'true',
    auth: { user, pass },
  });
}

function renderOtpEmail({ name, code, minutes }) {
  const safeName = name || 'there';
  return {
    subject: 'Your Kazi verification code',
    text: `Hi ${safeName},\n\nYour Kazi verification code is ${code}. It expires in ${minutes} minutes.\n\nIf you did not request this code, you can ignore this email.\n\n— The Kazi team`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;background:#f6f8fa;border-radius:12px;">
      <h2 style="color:#1B5E20;margin-bottom:8px;">Verify your email</h2>
      <p style="color:#333;font-size:15px;line-height:1.5;">Hi ${safeName},</p>
      <p style="color:#333;font-size:15px;line-height:1.5;">Use the code below to finish signing in to Kazi. It expires in ${minutes} minutes.</p>
      <div style="margin:24px 0;text-align:center;">
        <div style="display:inline-block;background:#1B5E20;color:#FFD600;padding:16px 32px;border-radius:10px;font-size:32px;letter-spacing:6px;font-weight:700;">${code}</div>
      </div>
      <p style="color:#666;font-size:13px;line-height:1.5;">If you did not request this code, you can safely ignore this email.</p>
      <p style="color:#999;font-size:12px;margin-top:24px;">The Kazi team</p>
    </div>`,
  };
}

exports.sendEmailOtp = onCall(EMAIL_SECRETS, async ({ data }) => {
  const email = String(data?.email || '').trim().toLowerCase();
  const purpose = String(data?.purpose || 'login');
  const displayName = String(data?.name || '').trim();

  if (!email || !/^[\w-\.]+@([\w-]+\.)+[\w-]{2,4}$/.test(email)) {
    throw new HttpsError(
      'invalid-argument',
      'Enter a valid email address.',
    );
  }

  const allowedPurposes = ['login', 'register', 'reset'];
  const safePurpose = allowedPurposes.includes(purpose) ? purpose : 'login';

  const code = generateOtpCode();
  const expiresAt = Date.now() + OTP_TTL_MINUTES * 60 * 1000;

  const docId = `${safePurpose}_${email.replace(/[^a-z0-9]/gi, '_')}`;
  await db.collection('emailOtps').doc(docId).set({
    email,
    code,
    purpose: safePurpose,
    attempts: 0,
    expiresAt,
    createdAt: FieldValue.serverTimestamp(),
  });

  try {
    const mailer = getOtpMailer();
    const fromName = process.env.OTP_FROM_NAME || 'Kazi';
    const fromEmail = process.env.OTP_FROM_EMAIL || process.env.SMTP_USER;
    const message = renderOtpEmail({
      name: displayName,
      code,
      minutes: OTP_TTL_MINUTES,
    });
    await mailer.sendMail({
      from: `${fromName} <${fromEmail}>`,
      to: email,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    return { sent: true, expiresAt };
  } catch (error) {
    await db.collection('emailOtps').doc(docId).delete().catch(() => null);
    throw new HttpsError(
      'internal',
      'We could not send the verification email. Try again in a moment.',
    );
  }
});

exports.verifyEmailOtp = onCall(async ({ data }) => {
  const email = String(data?.email || '').trim().toLowerCase();
  const code = String(data?.code || '').trim();
  const purpose = String(data?.purpose || 'login');

  if (!email || !/^[\w-\.]+@([\w-]+\.)+[\w-]{2,4}$/.test(email)) {
    throw new HttpsError(
      'invalid-argument',
      'Enter a valid email address.',
    );
  }
  if (!/^\d{6}$/.test(code)) {
    throw new HttpsError(
      'invalid-argument',
      'Enter the 6-digit code from your email.',
    );
  }

  const allowedPurposes = ['login', 'register', 'reset'];
  const safePurpose = allowedPurposes.includes(purpose) ? purpose : 'login';
  const docId = `${safePurpose}_${email.replace(/[^a-z0-9]/gi, '_')}`;
  const doc = await db.collection('emailOtps').doc(docId).get();

  if (!doc.exists) {
    throw new HttpsError(
      'not-found',
      'No active verification code. Request a new one.',
    );
  }

  const record = doc.data() || {};
  if (Number(record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
    await db.collection('emailOtps').doc(docId).delete();
    throw new HttpsError(
      'resource-exhausted',
      'Too many attempts. Request a new code.',
    );
  }
  if (Number(record.expiresAt || 0) < Date.now()) {
    await db.collection('emailOtps').doc(docId).delete();
    throw new HttpsError(
      'deadline-exceeded',
      'The verification code has expired. Request a new one.',
    );
  }
  if (String(record.code) !== code) {
    await db.collection('emailOtps').doc(docId).update({
      attempts: FieldValue.increment(1),
    });
    throw new HttpsError(
      'invalid-argument',
      'The verification code is incorrect.',
    );
  }

  await db.collection('emailOtps').doc(docId).delete();
  return { verified: true, email };
});

// ===================== Account deletion =====================

async function deleteInBatches(query) {
  for (;;) {
    const page = await query.limit(400).get();
    if (page.docs.length === 0) return;
    const batch = db.batch();
    for (const document of page.docs) batch.delete(document.ref);
    await batch.commit();
  }
}

// Payment records stay, because they are financial records. Everything is safe to
// repeat if a step fails, so the sign-in account goes last.
exports.deleteAccount = onCall(async ({ auth }) => {
  const userId = requireAuth(auth);
  const jobs = db.collection('jobs');
  const disputes = db.collection('disputes');
  const userRef = db.collection('users').doc(userId);
  const walletRef = db.collection('wallets').doc(userId);

  const { openJobs, applications } = await db.runTransaction(async (transaction) => {
    const active = ['payment_pending', 'hired'];
    const undecided = ['open', 'investigating'];
    const [user, wallet, employing, working, filed, against, payments, open, applied] =
      await Promise.all([
        transaction.get(userRef),
        transaction.get(walletRef),
        transaction.get(jobs.where('employerId', '==', userId).where('status', 'in', active)),
        transaction.get(jobs.where('hiredWorkerId', '==', userId).where('status', '==', 'hired')),
        transaction.get(disputes.where('reporterId', '==', userId).where('status', 'in', undecided)),
        transaction.get(disputes.where('reportedId', '==', userId).where('status', 'in', undecided)),
        transaction.get(
          db
            .collection('transactions')
            .where('userId', '==', userId)
            .where('status', 'in', ['processing', 'needs_review']),
        ),
        transaction.get(jobs.where('employerId', '==', userId).where('status', '==', 'open')),
        transaction.get(
          db
            .collection('applications')
            .where('workerId', '==', userId)
            .where('status', 'in', ['pending', 'payment_pending']),
        ),
      ]);
    const refuse = (message) => {
      throw new HttpsError('failed-precondition', message);
    };
    if (user.data()?.isSuspended) {
      refuse('This account is suspended. Contact Kazi support.');
    }
    if (
      employing.docs.length + working.docs.length > 0 ||
      applied.docs.some((application) => application.data().status === 'payment_pending')
    ) {
      refuse('You have an active job. Finish or cancel it first.');
    }
    if (filed.docs.length + against.docs.length > 0) {
      refuse('You have an open dispute. Wait for the Kazi team to decide.');
    }
    if (payments.docs.length > 0) {
      refuse('A payment of yours is still being processed. Try again later.');
    }
    // Less than this cannot be withdrawn, so it must not block the deletion.
    if (Number(wallet.data()?.balanceKES || 0) >= MIN_WITHDRAWAL_KES) {
      refuse('You still have money in your Kazi wallet. Withdraw it first.');
    }
    transaction.delete(userRef);
    transaction.delete(walletRef);
    transaction.delete(db.collection('identityVerifications').doc(userId));
    return { openJobs: open.docs, applications: applied.docs };
  });

  const batch = db.batch();
  for (const job of openJobs.slice(0, 200)) {
    batch.update(job.ref, { status: 'cancelled', updatedAt: FieldValue.serverTimestamp() });
  }
  for (const application of applications.slice(0, 200)) {
    batch.update(application.ref, { status: 'withdrawn' });
  }
  await batch.commit();
  await deleteInBatches(db.collection('notifications').where('userId', '==', userId));
  const bucket = admin.storage().bucket();
  await Promise.all(
    ['identity', 'profiles'].map((folder) =>
      bucket.deleteFiles({ prefix: `${folder}/${userId}/` }),
    ),
  );
  try {
    await admin.auth().deleteUser(userId);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  return { status: 'deleted' };
});

// ===================== Back office =====================

Object.assign(
  exports,
  require('./admin')({
    db,
    messaging,
    requireAdmin,
    recordAudit,
    sendNotificationToUser,
    declineOtherApplications,
    releaseJobPayment,
    prepareRefund,
    refundToWallet,
    settleWithdrawal,
    refreshAverageRating,
  }),
);
