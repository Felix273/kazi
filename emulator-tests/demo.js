// Fills running emulators with made-up data, to try the back office safely.
// Only ever talks to the emulators on this computer. See the README.
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { GeoPoint, Timestamp, doc, setDoc } from 'firebase/firestore';
import { PROJECT } from './helpers.js';
import { startTwoStep } from './two-step.js';

const AUTH = 'http://127.0.0.1:9099';
const HOUR = 60;
const DAY = 24 * HOUR;
const ago = (minutes) => Timestamp.fromMillis(Date.now() - minutes * 60000);
const photo = (text) =>
  `https://placehold.co/600x380/e2e8f0/334155.png?text=${encodeURIComponent(text)}`;

async function account(localId, email, admin = false) {
  const send = (path, body) =>
    fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/${path}`, {
      method: 'POST',
      headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  await send('accounts', { localId, email, password: 'kazi-demo-1' });
  if (admin) {
    // Google only allows a second step on a confirmed email address.
    await send('accounts:update', {
      localId,
      emailVerified: true,
      customAttributes: JSON.stringify({ admin: true }),
    });
  }
}

const env = await initializeTestEnvironment({
  projectId: PROJECT,
  firestore: {
    host: '127.0.0.1',
    port: 8181,
    rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
  },
});
await env.clearFirestore();
await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, {
  method: 'DELETE',
  headers: { authorization: 'Bearer owner' },
});

await account('boss', 'admin@example.com', true);
const people = [
  ['w1', 'Wanjiru Kamau', 'jobseeker', 'Karen', 'pending'],
  ['w2', 'Brian Otieno', 'jobseeker', 'Westlands', 'verified'],
  ['w3', 'Achieng Ouma', 'jobseeker', 'Kibera', 'pending'],
  ['w4', 'Peter Mwangi', 'jobseeker', 'Kasarani', 'not_submitted'],
  ['e1', 'Kilimani Homes', 'employer', 'Kilimani', 'verified'],
  ['e2', 'Amina Yusuf', 'employer', 'Eastleigh', 'not_submitted'],
];
const places = ['Karen', 'Westlands', 'Kilimani', 'Kilimani', 'Eastleigh', 'Kasarani'];
const work = ['Cleaning', 'Plumbing', 'Painting', 'Gardening', 'Electrical'];

await env.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  const set = (path, data) => setDoc(doc(db, path), data);
  for (const [index, [id, name, role, neighborhood, verificationStatus]] of people.entries()) {
    const email = `${id}@example.com`;
    await account(id, email);
    await set(`users/${id}`, {
      name,
      role,
      email,
      neighborhood,
      verificationStatus,
      phone: `+2547000000${10 + index}`,
      isVerified: verificationStatus === 'verified',
      averageRating: id === 'w2' ? 4.5 : 0,
      ratingCount: id === 'w2' ? 2 : 0,
      totalJobsCompleted: id === 'w2' ? 6 : 0,
      createdAt: ago((index + 1) * 2 * DAY),
    });
    if (verificationStatus === 'pending') {
      await set(`identityVerifications/${id}`, {
        userId: id,
        idNumber: `1234567${index}`,
        idPhotoUrl: photo(`Sample ID: ${name}`),
        status: 'pending',
        submittedAt: ago((index + 2) * 5 * HOUR),
      });
    }
  }

  const statuses = ['open', 'completed', 'completed', 'open', 'completed', 'cancelled', 'completed'];
  for (let index = 0; index < 24; index++) {
    const id = `job${index}`;
    const status = statuses[index % statuses.length];
    const salary = 800 + ((index * 350) % 3000);
    const done = status === 'completed';
    const createdAt = ago(index * 14 * HOUR + 60);
    const employerId = index % 3 ? 'e1' : 'e2';
    const money = {
      employerPaysKES: Math.round(salary * 1.1),
      workerEarnsKES: salary * 0.95,
      platformFeeKES: salary * 0.15,
    };
    await set(`jobs/${id}`, {
      title: `${work[index % work.length]} work`,
      category: work[index % work.length],
      description: 'Bring your own tools. The gate is open from 8 in the morning.',
      neighborhood: places[index % places.length],
      employerId,
      status,
      paymentStatus: done ? 'released' : 'not_started',
      ...(done ? { hiredWorkerId: 'w2', hiredWorkerName: 'Brian Otieno' } : {}),
      salaryKES: salary,
      ...money,
      startDate: createdAt,
      createdAt,
    });
    if (done) {
      await set(`transactions/pay${index}`, {
        type: 'job_payment',
        status: 'released',
        userId: employerId,
        workerId: 'w2',
        jobId: id,
        amount: money.employerPaysKES,
        workerEarns: money.workerEarnsKES,
        phone: '254700000014',
        mpesaReceiptNumber: `SAMPLE${1000 + index}`,
        createdAt,
      });
    }
  }

  const held = async (id, title, paymentStatus, extra = {}) => {
    await set(`jobs/${id}`, {
      title,
      category: 'Painting',
      description: 'Two rooms, white paint.',
      neighborhood: 'Kilimani',
      employerId: 'e1',
      status: 'hired',
      paymentStatus,
      hiredWorkerId: 'w1',
      hiredApplicationId: `${id}_w1`,
      salaryKES: 2000,
      employerPaysKES: 2200,
      workerEarnsKES: 1900,
      platformFeeKES: 300,
      createdAt: ago(2 * DAY),
      ...extra,
    });
    await set(`applications/${id}_w1`, {
      jobId: id,
      jobTitle: title,
      workerId: 'w1',
      employerId: 'e1',
      status: 'accepted',
      appliedAt: ago(2 * DAY),
    });
    await set(`transactions/${id}-pay`, {
      type: 'job_payment',
      status: paymentStatus,
      userId: 'e1',
      employerId: 'e1',
      workerId: 'w1',
      jobId: id,
      amount: 2200,
      workerEarns: 1900,
      phone: '254700000014',
      mpesaReceiptNumber: `HELD${id.toUpperCase()}00`,
      createdAt: ago(2 * DAY),
      ...(paymentStatus === 'refunded' ? { refundedAmount: 2200 } : {}),
    });
    await set(`jobLocations/${id}`, { location: new GeoPoint(-1.2921, 36.7856) });
  };
  await held('held', 'Paint a living room', 'escrowed');
  await held('refund', 'Paint a fence', 'refunded', { status: 'cancelled', refundedAmountKES: 2200 });
  await set('applications/refund_w1', { jobId: 'refund', workerId: 'w1', employerId: 'e1', status: 'cancelled' });
  await set('wallets/e1', { balanceKES: 2200 });
  await set('transactions/refund_refund-pay', {
    type: 'refund',
    status: 'completed',
    userId: 'e1',
    jobId: 'refund',
    amount: 2200,
    description: 'Refund for Paint a fence',
    createdAt: ago(5 * HOUR),
  });
  await held('dispute', 'Paint a kitchen', 'frozen', { workStatus: 'in_progress' });
  await set('disputes/dispute_e1', {
    jobId: 'dispute',
    applicationId: 'dispute_w1',
    reporterId: 'e1',
    reportedId: 'w1',
    reason: 'incomplete',
    reasonLabel: 'Work not finished',
    description: 'Only one wall was painted and then the worker left.',
    photoUrls: [photo('Sample photo: wall')],
    status: 'open',
    createdAt: ago(20 * HOUR),
  });
  await set('checkins/c1', {
    jobId: 'dispute',
    workerId: 'w1',
    type: 'check_in',
    location: new GeoPoint(-1.2921, 36.7856),
    timestamp: ago(26 * HOUR),
  });
  await set('chats/dispute_w1', { jobId: 'dispute', employerId: 'e1', workerId: 'w1' });
  await set('chats/dispute_w1/messages/m1', {
    senderId: 'e1',
    text: 'Where did you go?',
    timestamp: ago(23 * HOUR),
  });
  await set('chats/dispute_w1/messages/m2', {
    senderId: 'w1',
    text: 'The paint ran out. I am buying more.',
    timestamp: ago(22 * HOUR),
  });
  await set('wallets/w2', { balanceKES: 3400, pendingWithdrawal: 900, totalEarnedKES: 9800, totalWithdrawnKES: 5500 });
  const withdrawal = { type: 'withdrawal', userId: 'w2', workerId: 'w2', phone: '254700000011' };
  await set('transactions/stuck', { ...withdrawal, status: 'processing', amount: 600, createdAt: ago(3 * HOUR) });
  await set('transactions/fresh', { ...withdrawal, status: 'processing', amount: 300, createdAt: ago(4) });
  await set('transactions/sent', { ...withdrawal, status: 'completed', amount: 5500, createdAt: ago(6 * DAY) });
  await set('transactions/boost', {
    type: 'boost',
    status: 'completed',
    tier: 'Premium',
    userId: 'e1',
    jobId: 'job0',
    amount: 200,
    createdAt: ago(3 * DAY),
  });
  await set('transactions/odd', {
    type: 'boost',
    status: 'needs_review',
    reviewReason: 'M-Pesa reported KES 20 but KES 200 was expected.',
    userId: 'e2',
    jobId: 'job3',
    amount: 200,
    receivedAmount: 20,
    phone: '254700000015',
    mpesaReceiptNumber: 'SAMPLEODD1',
    createdAt: ago(9 * HOUR),
  });
  await set('adminAlerts/payment_odd', {
    type: 'payment_review',
    message: 'M-Pesa reported KES 20 but KES 200 was expected.',
    userId: 'e2',
    jobId: 'job3',
    transactionId: 'odd',
    status: 'open',
    createdAt: ago(9 * HOUR),
  });
  await set('ratings/job1_e1', {
    jobId: 'job1',
    reviewerId: 'e1',
    revieweeId: 'w2',
    stars: 5,
    comment: 'On time and careful.',
    createdAt: ago(DAY),
  });
  await set('ratings/job2_e1', {
    jobId: 'job2',
    reviewerId: 'e1',
    revieweeId: 'w2',
    stars: 4,
    comment: '',
    createdAt: ago(2 * DAY),
  });
});
await env.cleanup();
await startTwoStep(AUTH, 9098);
console.log('Ready. Sign in with admin@example.com and the password kazi-demo-1.');
console.log('Any authenticator app works for the second step.');
