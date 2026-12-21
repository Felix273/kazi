'use strict';

const crypto = require('crypto');
const axios = require('axios');
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const nodemailer = require('nodemailer');
const { FieldValue, Timestamp, GeoPoint } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { computeFees } = require('./feeConfig');
const payouts = require('./payouts');
const {
  verifyCallbackToken,
  buildCallbackUrl,
  safeError,
  redactSecrets,
  extractStkResult,
  extractB2cResult,
  confirmWithDaraja,
} = require('./mpesaSecurity');

admin.initializeApp();
const db = admin.firestore();
const messaging = admin.messaging();

const REGION = 'europe-west1';
const callable = functions.region(REGION).https;

// Appended to the URLs we give Daraja; callbacks without it are rejected.
const MPESA_CALLBACK_SECRET = defineSecret('MPESA_CALLBACK_SECRET');

// Credentials live in Secret Manager; each function is bound only to the secrets it uses.
const MPESA_CONSUMER_KEY = defineSecret('MPESA_CONSUMER_KEY');
const MPESA_CONSUMER_SECRET = defineSecret('MPESA_CONSUMER_SECRET');
const MPESA_PASSKEY = defineSecret('MPESA_PASSKEY');
const MPESA_B2C_INITIATOR = defineSecret('MPESA_B2C_INITIATOR');
const MPESA_B2C_SECURITY_CREDENTIAL = defineSecret('MPESA_B2C_SECURITY_CREDENTIAL');
const SMTP_USER = defineSecret('SMTP_USER');
const SMTP_PASSWORD = defineSecret('SMTP_PASSWORD');

const SECRET_PARAMS = {
  MPESA_CALLBACK_SECRET,
  MPESA_CONSUMER_KEY,
  MPESA_CONSUMER_SECRET,
  MPESA_PASSKEY,
  MPESA_B2C_INITIATOR,
  MPESA_B2C_SECURITY_CREDENTIAL,
  SMTP_USER,
  SMTP_PASSWORD,
};
const DARAJA_SECRETS = [MPESA_CALLBACK_SECRET, MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_PASSKEY];
const B2C_SECRETS = [
  MPESA_CALLBACK_SECRET,
  MPESA_CONSUMER_KEY,
  MPESA_CONSUMER_SECRET,
  MPESA_B2C_INITIATOR,
  MPESA_B2C_SECURITY_CREDENTIAL,
];
const SMTP_SECRETS = [SMTP_USER, SMTP_PASSWORD];

const withCallbackSecret = functions.region(REGION).runWith({ secrets: [MPESA_CALLBACK_SECRET] });
const withDarajaSecrets = functions.region(REGION).runWith({ secrets: DARAJA_SECRETS });
const withB2cSecrets = functions.region(REGION).runWith({ secrets: B2C_SECRETS });
const withSmtpSecrets = functions.region(REGION).runWith({ secrets: SMTP_SECRETS });

// Secrets come from Secret Manager in the cloud and from the environment locally; plain config from the environment.
function configValue(name) {
  const secret = SECRET_PARAMS[name];
  return secret ? secret.value() : process.env[name];
}

function requireAuth(context) {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'You must be signed in to perform this action.',
    );
  }
  return context.auth.uid;
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('254')) return digits;
  if (digits.length === 10 && digits.startsWith('0')) {
    return `254${digits.substring(1)}`;
  }
  if (digits.length === 9) return `254${digits}`;
  throw new functions.https.HttpsError(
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

// kind is 'stk' or 'b2c'; ref is the id of the record we created before calling Daraja.
function secureCallbackUrl(url, kind, ref) {
  const secret = MPESA_CALLBACK_SECRET.value();
  if (!secret) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'M-Pesa callback secret is not configured.',
    );
  }
  return buildCallbackUrl(url, secret, kind, ref);
}

// Returns the authenticated record id, or null after answering 405/403 (no side effects).
function authenticateCallback(req, res, kind) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' });
    return null;
  }
  const ref = typeof req.query.ref === 'string' ? req.query.ref : '';
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!verifyCallbackToken(token, MPESA_CALLBACK_SECRET.value(), kind, ref)) {
    res.status(403).json({ error: 'forbidden' });
    return null;
  }
  return ref;
}

function requireMpesaConfig(keys, label = 'M-Pesa') {
  const missing = keys.filter((key) => !configValue(key));
  if (missing.length > 0) {
    throw new functions.https.HttpsError(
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
    `${configValue('MPESA_CONSUMER_KEY')}:${configValue('MPESA_CONSUMER_SECRET')}`,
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
    functions.logger.warn('FCM send failed', { userId, error: safeError(error) });
  }
}

async function declineOtherApplications(jobId, selectedApplicationId) {
  const snapshot = await db
    .collection('applications')
    .where('jobId', '==', jobId)
    .where('status', 'in', ['pending', 'payment_pending'])
    .get();
  const batch = db.batch();
  const declined = [];
  for (const document of snapshot.docs) {
    if (document.id !== selectedApplicationId) {
      batch.update(document.ref, {
        status: 'declined',
        declinedAt: FieldValue.serverTimestamp(),
      });
      declined.push(document.data());
    }
  }
  await batch.commit();
  await Promise.all(
    declined.map((application) =>
      sendNotificationToUser(
        application.workerId,
        'Application update',
        `Another applicant was chosen for ${application.jobTitle || 'the job'}.`,
        { type: 'application_declined', jobId },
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
    if (!jobSnapshot.exists || !applicationSnapshot.exists) {
      throw new Error('Job or application no longer exists.');
    }
    const job = jobSnapshot.data();
    const application = applicationSnapshot.data();

    if (job.status === 'hired' && job.hiredWorkerId === application.workerId) {
      transaction.set(
        transactionRef,
        {
          status: 'escrowed',
          mpesaReceiptNumber: receipt || paymentSnapshot.data()?.mpesaReceiptNumber || null,
          completedAt: paymentSnapshot.data()?.completedAt ||
            FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      return {
        employerId: job.employerId,
        workerId: application.workerId,
        job,
        alreadyFinalized: true,
      };
    }
    if (!['open', 'payment_pending'].includes(job.status)) {
      throw new Error('Job is not available for hiring.');
    }

    transaction.update(jobRef, {
      status: 'hired',
      paymentStatus: 'escrowed',
      hiredWorkerId: application.workerId,
      hiredWorkerName: application.workerName || 'Worker',
      hiredApplicationId: applicationId,
      hiredAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      pendingWorkerId: FieldValue.delete(),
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
    if (jobSnapshot.exists && jobSnapshot.data().status === 'payment_pending') {
      transaction.update(jobRef, {
        status: 'open',
        paymentStatus: 'failed',
        pendingWorkerId: FieldValue.delete(),
        escrowTransactionId: FieldValue.delete(),
        escrowAmountKES: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    transaction.set(
      applicationRef,
      { status: 'pending' },
      { merge: true },
    );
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

exports.initiateSTKPush = withDarajaSecrets.https.onCall(async (data, context) => {
  const employerId = requireAuth(context);
  const { jobId, applicationId, workerId } = data || {};
  if (!jobId || !applicationId || !workerId) {
    throw new functions.https.HttpsError(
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
      throw new functions.https.HttpsError('not-found', 'Job or application not found.');
    }
    const job = jobSnapshot.data();
    const application = applicationSnapshot.data();
    if (job.employerId !== employerId) {
      throw new functions.https.HttpsError('permission-denied', 'You do not own this job.');
    }
    if (job.status !== 'open') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'This job is not open for hiring.',
      );
    }
    if (application.jobId !== jobId || application.workerId !== workerId) {
      throw new functions.https.HttpsError('invalid-argument', 'Application mismatch.');
    }
    if (application.status !== 'pending') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'This application is no longer pending.',
      );
    }

    const fees = computeFees(job.salaryKES);
    const amount = Math.max(1, Math.round(fees.employerPaysKES));
    const workerEarns = fees.workerEarnsKES;
    const platformFee = fees.platformFeeKES;

    transaction.update(jobRef, {
      ...fees,
      escrowTransactionId: paymentRef.id,
      escrowAmountKES: amount,
      status: 'payment_pending',
      paymentStatus: 'pending',
      pendingWorkerId: workerId,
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
      createdAt: FieldValue.serverTimestamp(),
    });
    return { amount, workerEarns, platformFee };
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
    requireMpesaConfig(
      ['MPESA_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL'],
      'M-Pesa STK Push',
    );
    const token = await getAccessToken();
    const time = timestamp();
    const password = Buffer.from(
      `${process.env.MPESA_SHORTCODE}${configValue('MPESA_PASSKEY')}${time}`,
    ).toString('base64');
    const response = await axios.post(
      `${mpesaBaseUrl()}/mpesa/stkpush/v1/processrequest`,
      {
        BusinessShortCode: process.env.MPESA_SHORTCODE,
        Password: password,
        Timestamp: time,
        TransactionType: 'CustomerPayBillOnline',
        Amount: payment.amount,
        PartyA: phone,
        PartyB: process.env.MPESA_SHORTCODE,
        PhoneNumber: phone,
        CallBackURL: secureCallbackUrl(process.env.MPESA_CALLBACK_URL, 'stk', paymentRef.id),
        AccountReference: `KAZI-${jobId.substring(0, 12)}`,
        TransactionDesc: 'Kazi job escrow',
      },
      {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 30000,
      },
    );

    await paymentRef.set(
      {
        merchantRequestId: response.data.MerchantRequestID,
        checkoutRequestId: response.data.CheckoutRequestID,
        responseCode: response.data.ResponseCode,
        responseDescription: response.data.ResponseDescription,
      },
      { merge: true },
    );
    return {
      status: 'pending',
      transactionId: paymentRef.id,
      checkoutRequestId: response.data.CheckoutRequestID,
    };
  } catch (error) {
    functions.logger.error('STK push failed', safeError(error));
    await revertFailedHiring(
      { id: paymentRef.id, jobId, applicationId },
      redactSecrets(error.response?.data?.errorMessage || error.message),
    );
    if (error instanceof functions.https.HttpsError) throw error;
    throw new functions.https.HttpsError(
      'internal',
      redactSecrets(error.response?.data?.errorMessage) || 'M-Pesa request failed.',
    );
  }
});

exports.mockHireApplicant = callable.onCall(async (data, context) => {
  if (!isMockPayments()) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Demo payments are disabled outside the local test environment.',
    );
  }
  const employerId = requireAuth(context);
  const { jobId, applicationId, workerId } = data || {};
  if (!jobId || !applicationId || !workerId) {
    throw new functions.https.HttpsError(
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
      throw new functions.https.HttpsError(
        'not-found',
        'Job or application not found.',
      );
    }
    const job = jobSnapshot.data();
    const application = applicationSnapshot.data();
    if (job.employerId !== employerId) {
      throw new functions.https.HttpsError(
        'permission-denied',
        'You do not own this job.',
      );
    }
    if (job.status !== 'open') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'This job is not open for hiring.',
      );
    }
    if (application.jobId !== jobId || application.workerId !== workerId) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'Application mismatch.',
      );
    }
    if (application.status !== 'pending') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'This application is no longer pending.',
      );
    }

    const fees = computeFees(job.salaryKES);
    const amount = Math.max(1, Math.round(fees.employerPaysKES));
    const workerEarns = fees.workerEarnsKES;
    const platformFee = fees.platformFeeKES;

    transaction.update(jobRef, {
      ...fees,
      escrowTransactionId: paymentRef.id,
      escrowAmountKES: amount,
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

async function flagPayment(paymentRef, details) {
  const flagged = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(paymentRef);
    if (snapshot.data()?.status !== 'pending') return false;
    transaction.update(paymentRef, {
      status: 'flagged',
      flaggedAt: FieldValue.serverTimestamp(),
      ...details,
    });
    return true;
  });
  if (flagged) {
    const payment = (await paymentRef.get()).data() || {};
    await db.collection('adminAlerts').add({
      type: 'payment_flagged',
      message: `Payment ${paymentRef.id} flagged: ${details.flagReason}`,
      jobId: payment.jobId || null,
      transactionId: paymentRef.id,
      status: 'open',
      createdAt: FieldValue.serverTimestamp(),
    });
  }
}

exports.mpesaCallback = withCallbackSecret.https.onRequest(async (req, res) => {
  const ref = authenticateCallback(req, res, 'stk');
  if (!ref) return;
  try {
    const result = extractStkResult(req.body);
    if (!result) {
      res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback' });
      return;
    }
    // The signed ref names our record; Daraja's ids in the body must be the ones stored on it.
    const paymentDoc = await db.collection('transactions').doc(ref).get();
    const payment = paymentDoc.exists ? { id: paymentDoc.id, ...paymentDoc.data() } : null;
    const known =
      payment &&
      ['job_payment', 'boost'].includes(payment.type) &&
      payment.checkoutRequestId === result.checkoutRequestId &&
      (!payment.merchantRequestId || payment.merchantRequestId === result.merchantRequestId);
    if (!known) {
      res.status(404).json({ ResultCode: 1, ResultDesc: 'Unknown transaction' });
      return;
    }
    if (payment.status !== 'pending') {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Duplicate ignored' });
      return;
    }

    if (result.resultCode === 0) {
      const expectedAmount =
        payment.type === 'job_payment'
          ? Number((await db.collection('jobs').doc(payment.jobId).get()).data()?.escrowAmountKES)
          : Number(payment.amount);
      const verification = await confirmWithDaraja({
        enabled: process.env.MPESA_VERIFY_WITH_DARAJA === 'true',
        mock: isMockPayments(),
        checkoutRequestId: result.checkoutRequestId,
        expectedAmount,
      });
      const flagReason =
        result.amount !== expectedAmount || !Number.isFinite(expectedAmount)
          ? 'amount_mismatch'
          : !verification.confirmed
            ? verification.reason || 'daraja_not_confirmed'
            : null;
      if (flagReason) {
        await flagPayment(paymentDoc.ref, {
          flagReason,
          paidAmountKES: result.amount,
          expectedAmountKES: Number.isFinite(expectedAmount) ? expectedAmount : null,
          mpesaReceiptNumber: result.receipt,
        });
      } else if (payment.type === 'job_payment') {
        await finalizeHiring({
          jobId: payment.jobId,
          applicationId: payment.applicationId,
          transactionId: payment.id,
          receipt: result.receipt,
        });
      } else {
        await finalizeBoost(payment, result.receipt);
      }
    } else if (payment.type === 'job_payment') {
      await revertFailedHiring(payment, result.resultDesc);
    } else {
      await paymentDoc.ref.set(
        {
          status: 'failed',
          failureReason: result.resultDesc,
          completedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
    }
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    functions.logger.error('M-Pesa callback failed', safeError(error));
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

function assertNoActiveDispute(job) {
  if (job.disputeStatus === 'open' || job.paymentStatus === 'frozen') {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'This job is under dispute. Check-in and check-out are paused until it is resolved.',
    );
  }
}

exports.recordCheckIn = callable.onCall(async (data, context) => {
  const workerId = requireAuth(context);
  const { jobId, latitude, longitude } = data || {};
  const userLocation = { latitude: Number(latitude), longitude: Number(longitude) };
  if (!jobId || !Number.isFinite(userLocation.latitude) || !Number.isFinite(userLocation.longitude)) {
    throw new functions.https.HttpsError('invalid-argument', 'Valid location is required.');
  }

  const jobRef = db.collection('jobs').doc(jobId);
  const checkinRef = db.collection('checkins').doc();
  const result = await db.runTransaction(async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    if (!jobSnapshot.exists) {
      throw new functions.https.HttpsError('not-found', 'Job not found.');
    }
    const job = jobSnapshot.data();
    if (job.status !== 'hired' || job.hiredWorkerId !== workerId) {
      throw new functions.https.HttpsError(
        'permission-denied',
        'You are not the hired worker for this job.',
      );
    }
    if (job.workStatus === 'in_progress') {
      return {
        employerId: job.employerId,
        title: job.title,
        alreadyCheckedIn: true,
      };
    }
    assertNoActiveDispute(job);
    const jobLocation = job.location;
    const proximity = distanceKm(userLocation, {
      latitude: jobLocation.latitude,
      longitude: jobLocation.longitude,
    });
    if (proximity > 0.6) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `You are ${(proximity * 1000).toFixed(0)} metres from the job location.`,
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

function releaseTxn(
  jobId,
  actorId,
  {
    checkout = null,
    guardDispute = false,
    allowFrozen = false,
    jobUpdate = {},
  } = {},
) {
  const jobRef = db.collection('jobs').doc(jobId);
  const earningRef = db.collection('transactions').doc(`earning_${jobId}`);
  return async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    if (!jobSnapshot.exists) {
      throw new functions.https.HttpsError('not-found', 'Job not found.');
    }
    const job = jobSnapshot.data();
    if (actorId && ![job.hiredWorkerId, job.employerId].includes(actorId)) {
      throw new functions.https.HttpsError('permission-denied', 'Not a job participant.');
    }
    if (guardDispute) assertNoActiveDispute(job);
    if (job.paymentStatus === 'released') {
      const releasedAmount = Number(
        job.workerEarnsKES || computeFees(job.salaryKES).workerEarnsKES,
      );
      return { amount: releasedAmount, alreadyReleased: true, job };
    }
    if (
      job.paymentStatus !== 'escrowed' &&
      !(allowFrozen && job.paymentStatus === 'frozen')
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Job payment is not held in escrow.',
      );
    }

    const workerId = job.hiredWorkerId;
    const fees = computeFees(job.salaryKES);
    const amount = Number(job.workerEarnsKES || fees.workerEarnsKES);
    const platformFee = Number(job.platformFeeKES || fees.platformFeeKES);
    const walletRef = db.collection('wallets').doc(workerId);
    const userRef = db.collection('users').doc(workerId);
    const walletSnapshot = await transaction.get(walletRef);
    const currentBalance = Number(walletSnapshot.data()?.balanceKES || 0);
    const totalEarned = Number(walletSnapshot.data()?.totalEarnedKES || 0);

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
      createdAt: FieldValue.serverTimestamp(),
    });
    transaction.set(
      db.collection('transactions').doc(`platform_fee_${jobId}`),
      {
        userId: 'platform',
        employerId: job.employerId,
        workerId,
        jobId,
        type: 'platform_fee',
        amount: platformFee,
        description: `Platform fee for ${job.title || 'job'}`,
        status: 'completed',
        createdAt: FieldValue.serverTimestamp(),
      },
    );
    if (job.escrowTransactionId) {
      transaction.set(
        db.collection('transactions').doc(job.escrowTransactionId),
        { status: 'released', releasedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    transaction.update(jobRef, {
      status: 'completed',
      workStatus: 'completed',
      paymentStatus: 'released',
      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      ...jobUpdate,
    });
    if (checkout) transaction.set(checkout.ref, checkout.data);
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
  };
}

async function releaseJobPayment(jobId, actorId, options = {}) {
  return db.runTransaction(releaseTxn(jobId, actorId, options));
}

function refundTxn(
  jobId,
  {
    actorId = null,
    guardDispute = false,
    allowFrozen = false,
    precheck = null,
    applicationStatus = 'cancelled',
    jobUpdate = {},
  } = {},
) {
  const jobRef = db.collection('jobs').doc(jobId);
  return async (transaction) => {
    const jobSnapshot = await transaction.get(jobRef);
    if (!jobSnapshot.exists) {
      throw new functions.https.HttpsError('not-found', 'Job not found.');
    }
    const job = jobSnapshot.data();
    if (actorId && ![job.hiredWorkerId, job.employerId].includes(actorId)) {
      throw new functions.https.HttpsError('permission-denied', 'Not a job participant.');
    }
    if (guardDispute) assertNoActiveDispute(job);
    if (job.paymentStatus === 'refunded') {
      return { amount: Number(job.refundedAmountKES || 0), alreadyRefunded: true, job };
    }
    if (precheck) precheck(job);
    if (
      job.paymentStatus !== 'escrowed' &&
      !(allowFrozen && job.paymentStatus === 'frozen')
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Job payment is not held in escrow.',
      );
    }

    const amount = Number(
      job.escrowAmountKES ||
        Math.max(1, Math.round(computeFees(job.salaryKES).employerPaysKES)),
    );
    const walletRef = db.collection('wallets').doc(job.employerId);
    const walletSnapshot = await transaction.get(walletRef);
    const currentBalance = Number(walletSnapshot.data()?.balanceKES || 0);

    transaction.set(
      walletRef,
      {
        userId: job.employerId,
        balanceKES: currentBalance + amount,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    transaction.set(db.collection('transactions').doc(`refund_${job.escrowTransactionId || jobId}`), {
      userId: job.employerId,
      employerId: job.employerId,
      workerId: job.hiredWorkerId || null,
      jobId,
      type: 'refund',
      amount,
      description: `Refund for ${job.title || 'job'}`,
      status: 'completed',
      createdAt: FieldValue.serverTimestamp(),
    });
    if (job.escrowTransactionId) {
      transaction.set(
        db.collection('transactions').doc(job.escrowTransactionId),
        { status: 'refunded', refundedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    transaction.update(jobRef, {
      status: 'cancelled',
      workStatus: 'cancelled',
      paymentStatus: 'refunded',
      refundedAmountKES: amount,
      cancelledAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      ...(typeof jobUpdate === 'function' ? jobUpdate(job) : jobUpdate),
    });
    if (job.hiredApplicationId) {
      transaction.set(
        db.collection('applications').doc(job.hiredApplicationId),
        { status: typeof applicationStatus === 'function' ? applicationStatus(job) : applicationStatus, cancelledAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    return { amount, alreadyRefunded: false, job };
  };
}

exports.recordCheckOut = callable.onCall(async (data, context) => {
  const workerId = requireAuth(context);
  const { jobId, latitude, longitude } = data || {};
  const userLocation = { latitude: Number(latitude), longitude: Number(longitude) };
  if (
    !jobId ||
    !Number.isFinite(userLocation.latitude) ||
    !Number.isFinite(userLocation.longitude)
  ) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'jobId and a valid location are required.',
    );
  }
  const jobRef = db.collection('jobs').doc(jobId);
  const checkinRef = db.collection('checkins').doc();

  const jobSnapshot = await jobRef.get();
  if (!jobSnapshot.exists || jobSnapshot.data().hiredWorkerId !== workerId) {
    throw new functions.https.HttpsError('permission-denied', 'Not the hired worker.');
  }
  if (jobSnapshot.data().workStatus !== 'in_progress') {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Check in before checking out.',
    );
  }
  const job = jobSnapshot.data();
  assertNoActiveDispute(job);
  const jobLocation = job.location;
  if (
    distanceKm(userLocation, {
      latitude: jobLocation.latitude,
      longitude: jobLocation.longitude,
    }) > 0.8
  ) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'You are too far from the job location to check out.',
    );
  }

  const released = await releaseJobPayment(jobId, workerId, {
    guardDispute: true,
    checkout: {
      ref: checkinRef,
      data: {
        jobId,
        workerId,
        type: 'check_out',
        location: new GeoPoint(userLocation.latitude, userLocation.longitude),
        timestamp: FieldValue.serverTimestamp(),
      },
    },
  });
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

exports.cancelHiredJob = callable.onCall(async (data, context) => {
  const actorId = requireAuth(context);
  const { jobId } = data || {};
  if (!jobId) {
    throw new functions.https.HttpsError('invalid-argument', 'jobId is required.');
  }

  const refund = await db.runTransaction(
    refundTxn(jobId, {
      actorId,
      guardDispute: true,
      precheck: (job) => {
        if (job.status !== 'hired') {
          throw new functions.https.HttpsError(
            'failed-precondition',
            'Only a hired job that has not started can be cancelled.',
          );
        }
        if (job.workStatus === 'in_progress') {
          throw new functions.https.HttpsError(
            'failed-precondition',
            'Work has started. File a dispute to resolve this job.',
          );
        }
      },
      applicationStatus: (job) =>
        actorId === job.employerId ? 'cancelled' : 'withdrawn',
      jobUpdate: (job) =>
        actorId === job.employerId
          ? {}
          : {
              status: 'open',
              paymentStatus: 'not_started',
              workStatus: FieldValue.delete(),
              hiredWorkerId: FieldValue.delete(),
              hiredWorkerName: FieldValue.delete(),
              hiredApplicationId: FieldValue.delete(),
              hiredAt: FieldValue.delete(),
              escrowTransactionId: FieldValue.delete(),
              escrowAmountKES: FieldValue.delete(),
              cancelledAt: FieldValue.delete(),
            },
    }),
  );

  const { job } = refund;
  const byEmployer = actorId === job.employerId;
  if (!refund.alreadyRefunded) {
    await sendNotificationToUser(
      byEmployer ? job.hiredWorkerId : job.employerId,
      byEmployer ? 'Job cancelled' : 'Worker withdrew',
      byEmployer
        ? `${job.title || 'The job'} was cancelled by the employer.`
        : `${job.hiredWorkerName || 'The worker'} withdrew from ${job.title || 'your job'}. KES ${refund.amount.toFixed(0)} was refunded to your Kazi wallet and the job is open again.`,
      { type: byEmployer ? 'job_cancelled' : 'worker_withdrew', jobId },
    );
  }
  return {
    status: refund.alreadyRefunded || byEmployer ? 'cancelled' : 'reopened',
    refundedKES: refund.amount,
    alreadyRefunded: Boolean(refund.alreadyRefunded),
  };
});

exports.processJobPayment = callable.onCall(async (data, context) => {
  const userId = requireAuth(context);
  const { jobId } = data || {};
  if (!jobId) {
    throw new functions.https.HttpsError('invalid-argument', 'jobId is required.');
  }
  const jobSnapshot = await db.collection('jobs').doc(jobId).get();
  if (!jobSnapshot.exists) {
    throw new functions.https.HttpsError('not-found', 'Job not found.');
  }
  const job = jobSnapshot.data();
  if (job.employerId !== userId) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Only the employer can manually release this payment.',
    );
  }
  if (job.workStatus !== 'in_progress') {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Work must be in progress before payment can be released.',
    );
  }
  const result = await releaseJobPayment(jobId, userId, { guardDispute: true });
  return { status: 'released', amount: result.amount };
});

exports.initiateB2CPayout = withB2cSecrets.https.onCall(async (data, context) => {
  const workerId = requireAuth(context);
  const amount = Math.round(Number(data?.amount));
  const phone = normalizePhone(data?.phone);
  if (!Number.isFinite(amount) || amount < 50) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Minimum withdrawal is KES 50.',
    );
  }

  const mock = isMockPayments();
  const walletRef = db.collection('wallets').doc(workerId);
  const payoutRef = db.collection('transactions').doc();
  await db.runTransaction(async (transaction) => {
    const walletSnapshot = await transaction.get(walletRef);
    const balance = Number(walletSnapshot.data()?.balanceKES || 0);
    if (balance < amount) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Insufficient wallet balance.',
      );
    }
    transaction.set(
      walletRef,
      {
        userId: workerId,
        balanceKES: balance - amount,
        ...(mock
          ? { totalWithdrawnKES: FieldValue.increment(amount) }
          : { pendingWithdrawal: FieldValue.increment(amount) }),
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
      status: mock ? 'completed' : 'processing',
      createdAt: FieldValue.serverTimestamp(),
      ...(mock ? { completedAt: FieldValue.serverTimestamp() } : {}),
    });
  });

  if (mock) {
    return { status: 'completed', transactionId: payoutRef.id };
  }

  const required = [
    'MPESA_B2C_SHORTCODE',
    'MPESA_B2C_INITIATOR',
    'MPESA_B2C_SECURITY_CREDENTIAL',
    'MPESA_B2C_RESULT_URL',
    'MPESA_B2C_TIMEOUT_URL',
  ];
  const missing = required.filter((key) => !configValue(key));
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
    throw new functions.https.HttpsError(
      'failed-precondition',
      `B2C is not configured. Missing: ${missing.join(', ')}`,
    );
  }

  let requestSent = false;
  let response;
  try {
    const token = await getAccessToken();
    const body = {
      InitiatorName: configValue('MPESA_B2C_INITIATOR'),
      SecurityCredential: configValue('MPESA_B2C_SECURITY_CREDENTIAL'),
      CommandID: 'BusinessPayment',
      Amount: amount,
      PartyA: process.env.MPESA_B2C_SHORTCODE,
      PartyB: phone,
      Remarks: 'Kazi wallet withdrawal',
      QueueTimeOutURL: secureCallbackUrl(process.env.MPESA_B2C_TIMEOUT_URL, 'b2c', payoutRef.id),
      ResultURL: secureCallbackUrl(process.env.MPESA_B2C_RESULT_URL, 'b2c', payoutRef.id),
      Occasion: `KAZI-${workerId.substring(0, 8)}`,
    };
    requestSent = true;
    response = await axios.post(`${mpesaBaseUrl()}/mpesa/b2c/v1/paymentrequest`, body, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 30000,
    });
  } catch (error) {
    // Refund only when Daraja certainly did not take the request; otherwise an admin reviews it.
    const status = error.response?.status;
    const definitive = !requestSent || (status >= 400 && status < 500);
    functions.logger.error('B2C request failed', safeError(error));
    await payouts.failB2cRequest({
      db,
      payoutId: payoutRef.id,
      definitive,
      reason: redactSecrets(error.message),
    });
    throw new functions.https.HttpsError(
      'internal',
      definitive
        ? 'B2C request failed.'
        : 'The withdrawal request could not be confirmed. It is under review and your balance is held.',
    );
  }

  await payouts.saveConversationIds({
    db,
    payoutId: payoutRef.id,
    ids: {
      conversationId: response.data.ConversationID,
      originatorConversationId: response.data.OriginatorConversationID,
    },
  });
  return {
    status: 'processing',
    transactionId: payoutRef.id,
    conversationId: response.data.ConversationID,
  };
});

async function completeB2C(req, res, isTimeout) {
  const ref = authenticateCallback(req, res, 'b2c');
  if (!ref) return;
  try {
    const result = extractB2cResult(req.body);
    if (!result) {
      res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback' });
      return;
    }
    const { outcome } = await payouts.handleB2cCallback({ db, ref, result, isTimeout });
    if (outcome === 'unknown' || outcome === 'mismatch') {
      res.status(404).json({ ResultCode: 1, ResultDesc: 'Unknown transaction' });
      return;
    }
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    functions.logger.error('M-Pesa B2C callback failed', safeError(error));
    res.status(500).json({ ResultCode: 1, ResultDesc: 'Internal error' });
  }
}

exports.mpesaB2CResult = withCallbackSecret.https.onRequest((req, res) =>
  completeB2C(req, res, false),
);

exports.mpesaB2CTimeout = withCallbackSecret.https.onRequest((req, res) =>
  completeB2C(req, res, true),
);

// Withdrawals stuck in processing are flagged for an admin; money is never refunded or retried here.
exports.flagStuckPayouts = functions
  .region(REGION)
  .pubsub.schedule('every 15 minutes')
  .onRun(async () => {
    const minutes = Number(process.env.PAYOUT_STUCK_MINUTES) || 30;
    const { flagged } = await payouts.sweepStuckPayouts({
      db,
      now: new Date(),
      thresholdMs: minutes * 60 * 1000,
    });
    if (flagged.length > 0) functions.logger.warn('Payouts flagged for review', { count: flagged.length });
    return null;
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
    if (paymentSnapshot.exists && paymentSnapshot.data().status === 'completed') {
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

exports.initiateBoostPayment = withDarajaSecrets.https.onCall(async (data, context) => {
  const employerId = requireAuth(context);
  const { jobId, tier } = data || {};
  const config = BOOST_TIERS[tier];
  if (!jobId || !config) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid job or boost tier.');
  }
  const jobSnapshot = await db.collection('jobs').doc(jobId).get();
  if (!jobSnapshot.exists) {
    throw new functions.https.HttpsError('not-found', 'Job not found.');
  }
  const job = jobSnapshot.data();
  if (job.employerId !== employerId) {
    throw new functions.https.HttpsError('permission-denied', 'You do not own this job.');
  }
  if (job.status !== 'open') {
    throw new functions.https.HttpsError('failed-precondition', 'Only open jobs can be boosted.');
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
    createdAt: FieldValue.serverTimestamp(),
  };
  await paymentRef.set(payment);

  if (isMockPayments()) {
    await finalizeBoost(payment, `MOCK-${Date.now()}`);
    return { status: 'mock_completed', transactionId: paymentRef.id };
  }

  try {
    requireMpesaConfig(
      ['MPESA_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL'],
      'M-Pesa STK Push',
    );
    const token = await getAccessToken();
    const time = timestamp();
    const password = Buffer.from(
      `${process.env.MPESA_SHORTCODE}${configValue('MPESA_PASSKEY')}${time}`,
    ).toString('base64');
    const response = await axios.post(
      `${mpesaBaseUrl()}/mpesa/stkpush/v1/processrequest`,
      {
        BusinessShortCode: process.env.MPESA_SHORTCODE,
        Password: password,
        Timestamp: time,
        TransactionType: 'CustomerPayBillOnline',
        Amount: config.amount,
        PartyA: phone,
        PartyB: process.env.MPESA_SHORTCODE,
        PhoneNumber: phone,
        CallBackURL: secureCallbackUrl(process.env.MPESA_CALLBACK_URL, 'stk', paymentRef.id),
        AccountReference: `BOOST-${jobId.substring(0, 12)}`,
        TransactionDesc: `Kazi ${tier} boost`,
      },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 30000 },
    );
    await paymentRef.set(
      {
        checkoutRequestId: response.data.CheckoutRequestID,
        merchantRequestId: response.data.MerchantRequestID,
      },
      { merge: true },
    );
    return { status: 'pending', transactionId: paymentRef.id };
  } catch (error) {
    await paymentRef.set(
      { status: 'failed', failureReason: redactSecrets(error.message) },
      { merge: true },
    );
    throw new functions.https.HttpsError('internal', 'Boost payment request failed.');
  }
});

exports.sendNotification = callable.onCall(async (data, context) => {
  const callerId = requireAuth(context);
  const { userId, title, message, type, jobId } = data || {};
  if (!userId || !message) {
    throw new functions.https.HttpsError('invalid-argument', 'userId and message are required.');
  }
  if (jobId) {
    const job = (await db.collection('jobs').doc(jobId).get()).data();
    if (!job || ![job.employerId, job.hiredWorkerId].includes(callerId)) {
      throw new functions.https.HttpsError('permission-denied', 'Not a job participant.');
    }
    if (![job.employerId, job.hiredWorkerId].includes(userId)) {
      throw new functions.https.HttpsError('permission-denied', 'Invalid notification recipient.');
    }
  } else if (callerId !== userId && context.auth.token.admin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Not allowed.');
  }
  await sendNotificationToUser(
    userId,
    title || 'Kazi',
    message,
    { type: type || 'general', ...(jobId ? { jobId } : {}) },
  );
  return { success: true };
});

exports.sendBulkNotification = callable.onCall(async (data, context) => {
  requireAuth(context);
  if (context.auth.token.admin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }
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

exports.alertAdmin = callable.onCall(async (data, context) => {
  const userId = requireAuth(context);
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

exports.notifyNearbyJobSeekers = functions
  .region(REGION)
  .firestore.document('jobs/{jobId}')
  .onCreate(async (snapshot, context) => {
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
        if (
          !worker.fcmToken ||
          worker.notificationSettings?.newJobs === false ||
          !jobLocation
        ) return false;
        const latitude = Number(worker.lat);
        const longitude = Number(worker.lng);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
        return distanceKm(
          { latitude, longitude },
          { latitude: jobLocation.latitude, longitude: jobLocation.longitude },
        ) <= 10;
      })
      .map((worker) => worker.fcmToken);
    if (tokens.length === 0) return null;
    return messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: job.isUrgent ? 'Urgent Job!' : 'New Job Nearby',
        body: `${job.title} — ${job.neighborhood} — KES ${job.salaryKES}`,
      },
      data: { type: 'KAZI_NEW_JOB', jobId: context.params.jobId },
    });
  });

exports.notifyChatRecipient = functions
  .region(REGION)
  .firestore.document('chats/{chatId}/messages/{messageId}')
  .onCreate(async (snapshot, context) => {
    const message = snapshot.data();
    const chatSnapshot = await db.collection('chats').doc(context.params.chatId).get();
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
        chatId: context.params.chatId,
        jobId: chat.jobId || '',
      },
    );
    return null;
  });

exports.reviewUserVerification = callable.onCall(async (data, context) => {
  requireAuth(context);
  if (context.auth.token.admin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }
  const { userId, approved, rejectionReason } = data || {};
  if (!userId) {
    throw new functions.https.HttpsError('invalid-argument', 'userId is required.');
  }
  const newStatus = approved ? 'verified' : 'rejected';
  const batch = db.batch();

  const verificationRef = db.collection('identityVerifications').doc(userId);
  batch.set(
    verificationRef,
    {
      status: newStatus,
      reviewedBy: context.auth.uid,
      reviewedAt: FieldValue.serverTimestamp(),
      ...(rejectionReason ? { rejectionReason } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  const userRef = db.collection('users').doc(userId);
  batch.update(userRef, {
    verificationStatus: newStatus,
    isVerified: Boolean(approved),
    updatedAt: FieldValue.serverTimestamp(),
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

exports.triggerRatingPrompt = functions
  .region(REGION)
  .firestore.document('jobs/{jobId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    if (before.status === 'completed' || after.status !== 'completed') return null;
    await Promise.all([
      sendNotificationToUser(
        after.employerId,
        'Rate your worker',
        `How was the work on ${after.title || 'your job'}?`,
        { type: 'rating_prompt', jobId: context.params.jobId },
      ),
      sendNotificationToUser(
        after.hiredWorkerId,
        'Rate your employer',
        `How was your experience on ${after.title || 'this job'}?`,
        { type: 'rating_prompt', jobId: context.params.jobId },
      ),
    ]);
    return null;
  });

exports.onJobCancelled = functions
  .region(REGION)
  .firestore.document('jobs/{jobId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    if (before.status === 'cancelled' || after.status !== 'cancelled') return null;

    const jobId = context.params.jobId;
    const snapshot = await db
      .collection('applications')
      .where('jobId', '==', jobId)
      .where('status', 'in', ['pending', 'payment_pending'])
      .get();
    if (snapshot.empty) return null;

    const batch = db.batch();
    for (const document of snapshot.docs) {
      batch.update(document.ref, {
        status: 'declined',
        declinedAt: FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
    await Promise.all(
      snapshot.docs.map((document) =>
        sendNotificationToUser(
          document.data().workerId,
          'Job cancelled',
          `${after.title || 'The job'} was cancelled by the employer.`,
          { type: 'job_cancelled', jobId },
        ),
      ),
    );
    return null;
  });

exports.fileDispute = callable.onCall(async (data, context) => {
  const reporterId = requireAuth(context);
  const {
    jobId,
    applicationId,
    reason,
    reasonLabel,
    description,
    photoUrls,
  } = data || {};
  if (!jobId || !applicationId || !reason) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'jobId, applicationId and reason are required.',
    );
  }

  const [jobSnapshot, applicationSnapshot] = await Promise.all([
    db.collection('jobs').doc(jobId).get(),
    db.collection('applications').doc(applicationId).get(),
  ]);
  if (!jobSnapshot.exists || !applicationSnapshot.exists) {
    throw new functions.https.HttpsError('not-found', 'Job or application not found.');
  }
  const job = jobSnapshot.data();
  const application = applicationSnapshot.data();
  if (application.jobId !== jobId) {
    throw new functions.https.HttpsError('invalid-argument', 'Application mismatch.');
  }
  if (!job.hiredWorkerId || application.workerId !== job.hiredWorkerId) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Disputes can only be filed for the hired application on this job.',
    );
  }
  const participants = [job.employerId, job.hiredWorkerId];
  if (!participants.includes(reporterId)) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Only job participants can file a dispute.',
    );
  }
  const reportedId = reporterId === job.employerId
    ? job.hiredWorkerId
    : job.employerId;
  const safePhotoUrls = Array.isArray(photoUrls)
    ? photoUrls
        .filter((url) => typeof url === 'string' && /^https:\/\//i.test(url))
        .slice(0, 3)
    : [];
  const disputeRef = db.collection('disputes').doc(`${jobId}_${reporterId}`);

  await db.runTransaction(async (transaction) => {
    const existing = await transaction.get(disputeRef);
    if (existing.exists && ['open', 'investigating'].includes(existing.data().status)) {
      throw new functions.https.HttpsError(
        'already-exists',
        'You already have an open dispute for this job.',
      );
    }
    transaction.set(disputeRef, {
      jobId,
      applicationId,
      reporterId,
      reportedId,
      reason,
      reasonLabel: reasonLabel || reason,
      description: String(description || '').substring(0, 1000),
      photoUrls: safePhotoUrls,
      status: 'open',
      resolution: '',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (job.paymentStatus === 'escrowed') {
      transaction.update(jobSnapshot.ref, {
        paymentStatus: 'frozen',
        disputeStatus: 'open',
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (job.escrowTransactionId) {
        transaction.set(
          db.collection('transactions').doc(job.escrowTransactionId),
          { status: 'frozen', disputeId: disputeRef.id },
          { merge: true },
        );
      }
    } else {
      transaction.update(jobSnapshot.ref, {
        disputeStatus: 'open',
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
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

exports.resolveDispute = callable.onCall(async (data, context) => {
  requireAuth(context);
  if (context.auth.token.admin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }
  const { disputeId, resolution, releasePayment, refundEmployer, dismiss } = data || {};
  if (!disputeId || !resolution) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'disputeId and resolution are required.',
    );
  }
  const chosenCount = [Boolean(releasePayment), Boolean(refundEmployer), Boolean(dismiss)].filter(Boolean).length;
  if (chosenCount !== 1) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Choose exactly one outcome: releasePayment, refundEmployer, or dismiss.',
    );
  }
  const disputeRef = db.collection('disputes').doc(disputeId);

  const outcome = await db.runTransaction(async (transaction) => {
    const disputeSnapshot = await transaction.get(disputeRef);
    if (!disputeSnapshot.exists) {
      throw new functions.https.HttpsError('not-found', 'Dispute not found.');
    }
    const dispute = disputeSnapshot.data();
    if (dispute.status === 'resolved') {
      return { dispute, alreadyResolved: true };
    }

    let payment = null;
    if (releasePayment) {
      payment = await releaseTxn(dispute.jobId, null, { allowFrozen: true })(transaction);
    } else if (refundEmployer) {
      payment = await refundTxn(dispute.jobId, { allowFrozen: true })(transaction);
    } else if (dismiss) {
      const jobSnap = await transaction.get(db.collection('jobs').doc(dispute.jobId));
      if (jobSnap.exists && ['escrowed', 'frozen'].includes(jobSnap.data().paymentStatus)) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Cannot dismiss a dispute while payment is held in escrow. Choose releasePayment or refundEmployer.',
        );
      }
    }
    transaction.set(
      db.collection('jobs').doc(dispute.jobId),
      { disputeStatus: 'resolved', updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    transaction.update(disputeRef, {
      status: 'resolved',
      outcome: releasePayment ? 'released' : refundEmployer ? 'refunded' : 'dismissed',
      resolution,
      resolvedBy: context.auth.uid,
      resolvedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { dispute, alreadyResolved: false, payment };
  });

  if (outcome.alreadyResolved) return { status: 'resolved', alreadyResolved: true };

  const { dispute, payment } = outcome;
  const notifications = [dispute.reporterId, dispute.reportedId].map((userId) =>
    sendNotificationToUser(userId, 'Dispute resolved', resolution, {
      type: 'dispute_resolved',
      jobId: dispute.jobId,
      disputeId,
    }),
  );
  if (payment && refundEmployer && !payment.alreadyRefunded) {
    notifications.push(
      sendNotificationToUser(
        payment.job.employerId,
        'Refund issued',
        `KES ${payment.amount.toFixed(0)} has been refunded to your Kazi wallet.`,
        { type: 'KAZI_PAYMENT', jobId: dispute.jobId },
      ),
    );
  }
  if (payment && releasePayment && !payment.alreadyReleased) {
    notifications.push(
      sendNotificationToUser(
        payment.job.hiredWorkerId,
        'Payment released',
        `KES ${payment.amount.toFixed(0)} has been added to your Kazi wallet.`,
        { type: 'KAZI_PAYMENT', jobId: dispute.jobId },
      ),
    );
  }
  await Promise.all(notifications);
  return { status: 'resolved' };
});

exports.updateAverageRating = functions
  .region(REGION)
  .firestore.document('ratings/{ratingId}')
  .onCreate(async (snapshot) => {
    const rating = snapshot.data();
    const ratings = await db
      .collection('ratings')
      .where('revieweeId', '==', rating.revieweeId)
      .get();
    const values = ratings.docs
      .map((document) => Number(document.data().stars || 0))
      .filter((stars) => stars >= 1 && stars <= 5);
    if (values.length === 0) return null;
    const average = values.reduce((sum, stars) => sum + stars, 0) / values.length;
    await db.collection('users').doc(rating.revieweeId).set(
      {
        averageRating: Number(average.toFixed(2)),
        ratingCount: values.length,
      },
      { merge: true },
    );
    return null;
  });

// ===================== Email OTP =====================

const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_RATE_WINDOW_MS = 60 * 60 * 1000;
const OTP_MAX_SENDS_PER_WINDOW = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function otpDocId(purpose, email) {
  const hash = crypto.createHash('sha256').update(email).digest('hex').slice(0, 32);
  return `${purpose}_${hash}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function getOtpMailer() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 465);
  const user = configValue('SMTP_USER');
  const pass = configValue('SMTP_PASSWORD');
  if (!host || !user || !pass) {
    throw new functions.https.HttpsError(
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
  const htmlName = escapeHtml(safeName);
  return {
    subject: 'Your Kazi verification code',
    text: `Hi ${safeName},\n\nYour Kazi verification code is ${code}. It expires in ${minutes} minutes.\n\nIf you did not request this code, you can ignore this email.\n\n— The Kazi team`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;background:#f6f8fa;border-radius:12px;">
      <h2 style="color:#1B5E20;margin-bottom:8px;">Verify your email</h2>
      <p style="color:#333;font-size:15px;line-height:1.5;">Hi ${htmlName},</p>
      <p style="color:#333;font-size:15px;line-height:1.5;">Use the code below to finish signing in to Kazi. It expires in ${minutes} minutes.</p>
      <div style="margin:24px 0;text-align:center;">
        <div style="display:inline-block;background:#1B5E20;color:#FFD600;padding:16px 32px;border-radius:10px;font-size:32px;letter-spacing:6px;font-weight:700;">${code}</div>
      </div>
      <p style="color:#666;font-size:13px;line-height:1.5;">If you did not request this code, you can safely ignore this email.</p>
      <p style="color:#999;font-size:12px;margin-top:24px;">The Kazi team</p>
    </div>`,
  };
}

exports.sendEmailOtp = withSmtpSecrets.https.onCall(async (data, context) => {
  const email = String(data?.email || '').trim().toLowerCase();
  const purpose = String(data?.purpose || 'login');
  const displayName = String(data?.name || '').trim().slice(0, 80);

  if (!email || !EMAIL_PATTERN.test(email)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Enter a valid email address.',
    );
  }

  const allowedPurposes = ['login', 'register', 'reset'];
  const safePurpose = allowedPurposes.includes(purpose) ? purpose : 'login';

  const code = generateOtpCode();
  const now = Date.now();
  const expiresAt = now + OTP_TTL_MINUTES * 60 * 1000;
  const emailHash = crypto.createHash('sha256').update(email).digest('hex').slice(0, 32);
  const rateRef = db.collection('emailOtpRateLimits').doc(emailHash);
  const docRef = db.collection('emailOtps').doc(otpDocId(safePurpose, email));

  await db.runTransaction(async (transaction) => {
    const rateSnap = await transaction.get(rateRef);
    const rate = rateSnap.data() || {};
    const lastSentAt = Number(rate.lastSentAt || 0);
    if (now - lastSentAt < OTP_COOLDOWN_MS) {
      throw new functions.https.HttpsError(
        'resource-exhausted',
        'Please wait a minute before requesting another code.',
      );
    }
    const windowStart = Number(rate.windowStart || 0);
    const inWindow = now - windowStart < OTP_RATE_WINDOW_MS;
    const count = inWindow ? Number(rate.count || 0) : 0;
    if (count >= OTP_MAX_SENDS_PER_WINDOW) {
      throw new functions.https.HttpsError(
        'resource-exhausted',
        'Too many verification codes requested. Try again in an hour.',
      );
    }
    transaction.set(rateRef, {
      windowStart: inWindow ? windowStart : now,
      count: count + 1,
      lastSentAt: now,
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.set(docRef, {
      email,
      code,
      purpose: safePurpose,
      attempts: 0,
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
    });
  });

  try {
    const mailer = getOtpMailer();
    const fromName = process.env.OTP_FROM_NAME || 'Kazi';
    const fromEmail = process.env.OTP_FROM_EMAIL || configValue('SMTP_USER');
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
    await docRef.delete().catch(() => null);
    if (error instanceof functions.https.HttpsError) throw error;
    functions.logger.error('Email OTP send failed', safeError(error));
    throw new functions.https.HttpsError(
      'internal',
      'We could not send the verification email. Try again in a moment.',
    );
  }
});

exports.verifyEmailOtp = callable.onCall(async (data, context) => {
  const email = String(data?.email || '').trim().toLowerCase();
  const code = String(data?.code || '').trim();
  const purpose = String(data?.purpose || 'login');

  if (!email || !EMAIL_PATTERN.test(email)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Enter a valid email address.',
    );
  }
  if (!/^\d{6}$/.test(code)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Enter the 6-digit code from your email.',
    );
  }

  const allowedPurposes = ['login', 'register', 'reset'];
  const safePurpose = allowedPurposes.includes(purpose) ? purpose : 'login';
  const docRef = db.collection('emailOtps').doc(otpDocId(safePurpose, email));

  await db.runTransaction(async (transaction) => {
    const doc = await transaction.get(docRef);
    if (!doc.exists) {
      throw new functions.https.HttpsError(
        'not-found',
        'No active verification code. Request a new one.',
      );
    }

    const record = doc.data() || {};
    if (Number(record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      transaction.delete(docRef);
      throw new functions.https.HttpsError(
        'resource-exhausted',
        'Too many attempts. Request a new code.',
      );
    }
    if (Number(record.expiresAt || 0) < Date.now()) {
      transaction.delete(docRef);
      throw new functions.https.HttpsError(
        'deadline-exceeded',
        'The verification code has expired. Request a new one.',
      );
    }
    if (String(record.code) !== code) {
      transaction.update(docRef, { attempts: FieldValue.increment(1) });
      throw new functions.https.HttpsError(
        'invalid-argument',
        'The verification code is incorrect.',
      );
    }

    transaction.delete(docRef);
  });

  return { verified: true, email };
});

// ===================== Public Profile Sync =====================

exports.backfillPublicProfiles = callable.onCall(async (data, context) => {
  requireAuth(context);
  if (context.auth.token.admin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }

  const users = await db.collection('users').get();
  let updated = 0;
  for (let i = 0; i < users.docs.length; i += 400) {
    const batch = db.batch();
    for (const doc of users.docs.slice(i, i + 400)) {
      const user = doc.data() || {};
      batch.set(db.collection('publicProfiles').doc(doc.id), {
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
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      updated += 1;
    }
    await batch.commit();
  }

  return { success: true, updated };
});

exports.syncPublicProfile = functions
  .region(REGION)
  .firestore.document('users/{userId}')
  .onWrite(async (change, context) => {
    const publicRef = db.collection('publicProfiles').doc(context.params.userId);
    if (!change.after.exists) {
      await publicRef.delete();
      return null;
    }
    const user = change.after.data() || {};
    await publicRef.set({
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
      updatedAt: FieldValue.serverTimestamp(),
    });
    return null;
  });

// ===================== Safe Account Deletion =====================

exports.deleteAccount = callable.onCall(async (data, context) => {
  const uid = requireAuth(context);

  const [
    employerJobs,
    workerJobs,
    reporterDisputes,
    reportedDisputes,
    pendingWithdrawals,
    walletSnap,
  ] = await Promise.all([
    db.collection('jobs').where('employerId', '==', uid).where('status', 'in', ['payment_pending', 'hired']).limit(1).get(),
    db.collection('jobs').where('hiredWorkerId', '==', uid).where('status', 'in', ['payment_pending', 'hired']).limit(1).get(),
    db.collection('disputes').where('reporterId', '==', uid).where('status', 'in', ['open', 'investigating']).limit(1).get(),
    db.collection('disputes').where('reportedId', '==', uid).where('status', 'in', ['open', 'investigating']).limit(1).get(),
    db.collection('transactions').where('workerId', '==', uid).where('type', '==', 'withdrawal').where('status', 'in', ['processing', 'needs_review']).limit(1).get(),
    db.collection('wallets').doc(uid).get(),
  ]);

  if (!employerJobs.empty || !workerJobs.empty) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Complete or cancel your active jobs before deleting your account.',
    );
  }
  if (!reporterDisputes.empty || !reportedDisputes.empty) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Resolve your open disputes before deleting your account.',
    );
  }
  if (!pendingWithdrawals.empty) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Wait for pending withdrawals to complete before deleting your account.',
    );
  }
  if (Number(walletSnap.data()?.balanceKES || 0) > 0) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Withdraw your remaining wallet balance before deleting your account.',
    );
  }

  // Delete Auth first via Admin SDK so a failure never leaves a deleted profile with an active login.
  await admin.auth().deleteUser(uid);

  const batch = db.batch();
  batch.delete(db.collection('users').doc(uid));
  batch.delete(db.collection('publicProfiles').doc(uid));
  batch.delete(db.collection('wallets').doc(uid));
  batch.delete(db.collection('identityVerifications').doc(uid));
  await batch.commit();

  return { deleted: true };
});
