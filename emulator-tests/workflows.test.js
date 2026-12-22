// Runs Kazi's workflows against the real rules and functions in the Firebase
// emulators. Reads and writes copy the ones in lib/, so when a query or write
// changes there, change it here too. The steps build on each other, in order.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { after, before, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  GeoPoint,
  Timestamp,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';

setLogLevel('silent');
const PROJECT = 'demo-kazi';
const PIN = { latitude: -1.35, longitude: 36.7 };
const root = new URL('../', import.meta.url);
const image = [new Uint8Array([1]), { contentType: 'image/jpeg' }];

let env;
let mailServer;
let lastEmail = '';
let worker;
let otherWorker;
let employer;
let admin;

// Accepts every message and keeps the last one.
function startMailServer() {
  const server = net.createServer((socket) => {
    let receiving = false;
    socket.on('error', () => {});
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      const text = chunk.toString();
      if (receiving) {
        lastEmail += text;
        if (!lastEmail.includes('\r\n.\r\n')) return;
        receiving = false;
        socket.write('250 ok\r\n');
      } else if (/^EHLO/i.test(text)) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
      else if (/^AUTH/i.test(text)) socket.write('235 ok\r\n');
      else if (/^DATA/i.test(text)) {
        receiving = true;
        lastEmail = '';
        socket.write('354 go\r\n');
      } else if (/^QUIT/i.test(text)) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  });
  return new Promise((resolve) => server.listen(2525, '127.0.0.1', () => resolve(server)));
}

const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Calls a function in the region the app uses. */
async function call(name, uid, data, claims = {}) {
  const headers = { 'content-type': 'application/json' };
  if (uid) {
    // The emulator accepts unsigned tokens.
    const token = {
      sub: uid,
      user_id: uid,
      iss: `https://securetoken.google.com/${PROJECT}`,
      aud: PROJECT,
      iat: 1,
      exp: 9999999999,
      ...claims,
    };
    headers.authorization = `Bearer ${base64({ alg: 'none' })}.${base64(token)}.`;
  }
  const response = await fetch(`http://127.0.0.1:5002/${PROJECT}/africa-south1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error.message);
  return body.result;
}

/** Waits for a background function, up to 20 seconds. */
async function eventually(check, message) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(message);
}

const read = async (db, path) => (await getDoc(doc(db, path))).data();
const storageOf = (uid) => env.authenticatedContext(uid).storage();

const profile = (name, role) => ({
  name,
  phone: '+254700000000',
  role,
  email: 'user@example.com',
  photoUrl: null,
  neighborhood: 'Karen',
  lat: null,
  lng: null,
  skills: null,
  bio: null,
  verificationStatus: 'not_submitted',
  isVerified: false,
  averageRating: 0,
  totalJobsCompleted: 0,
  isAvailable: true,
  enableJobAlerts: true,
  enableStatusAlerts: true,
  preferredRadiusKm: 10,
  createdAt: Timestamp.now(),
});

function postJob(id) {
  const batch = writeBatch(employer);
  batch.set(doc(employer, `jobs/${id}`), {
    title: 'Clean a house',
    category: 'Cleaning',
    description: 'Two rooms',
    requirements: [],
    salaryKES: 100,
    employerPaysKES: 100 * 1.1,
    workerEarnsKES: 95,
    platformFeeKES: 15,
    duration: 1,
    durationType: 'hours',
    estimatedHours: 1,
    workerCount: 1,
    complexity: 'simple',
    startDate: Timestamp.now(),
    isUrgent: false,
    location: new GeoPoint(-1.3, 36.7),
    neighborhood: 'Karen',
    geohash: 'k',
    employerId: 'employer',
    employerName: 'Shop',
    status: 'open',
    paymentStatus: 'not_started',
    applicantCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(employer, `jobLocations/${id}`), {
    location: new GeoPoint(PIN.latitude, PIN.longitude),
    updatedAt: serverTimestamp(),
  });
  return batch.commit();
}

function apply(db, uid, jobId, claims = {}) {
  return runTransaction(db, async (transaction) => {
    const job = (await transaction.get(doc(db, `jobs/${jobId}`))).data();
    const user = (await transaction.get(doc(db, `users/${uid}`))).data();
    const application = doc(db, `applications/${jobId}_${uid}`);
    await transaction.get(application);
    transaction.set(application, {
      jobId,
      workerId: uid,
      workerName: user.name,
      workerRating: user.averageRating,
      isVerified: user.isVerified,
      totalJobsCompleted: user.totalJobsCompleted,
      status: 'pending',
      appliedAt: serverTimestamp(),
      employerId: job.employerId,
      ...claims,
    });
    transaction.update(doc(db, `jobs/${jobId}`), {
      applicantCount: increment(1),
      updatedAt: serverTimestamp(),
    });
  });
}

const hire = (jobId, uid) =>
  call('initiateSTKPush', 'employer', {
    jobId,
    applicationId: `${jobId}_${uid}`,
    workerId: uid,
    phone: '0700000000',
  });

function sendMessage(db, senderId, chatId, text, imageUrl = null) {
  const batch = writeBatch(db);
  batch.set(doc(collection(db, `chats/${chatId}/messages`)), {
    chatId,
    senderId,
    text,
    imageUrl,
    timestamp: serverTimestamp(),
    read: false,
  });
  batch.update(doc(db, `chats/${chatId}`), {
    lastMessage: text,
    lastMessageAt: serverTimestamp(),
    lastMessageSenderId: senderId,
    updatedAt: serverTimestamp(),
  });
  return batch.commit();
}

before(async () => {
  mailServer = await startMailServer();
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: {
      host: '127.0.0.1',
      port: 8181,
      rules: readFileSync(new URL('firestore.rules', root), 'utf8'),
    },
    storage: {
      host: '127.0.0.1',
      port: 9199,
      rules: readFileSync(new URL('storage.rules', root), 'utf8'),
    },
  });
  await env.clearFirestore();
  worker = env.authenticatedContext('worker').firestore();
  otherWorker = env.authenticatedContext('worker2').firestore();
  employer = env.authenticatedContext('employer').firestore();
  admin = env.authenticatedContext('admin', { admin: true }).firestore();
});

after(async () => {
  await env?.cleanup();
  mailServer?.close();
});

test('an emailed code verifies once and a wrong code does not', async () => {
  const request = { email: 'user@example.com', purpose: 'register' };
  await call('sendEmailOtp', null, request);
  const code = lastEmail.match(/code is (\d{6})/)[1];
  const wrongCode = code === '111111' ? '222222' : '111111';
  await assert.rejects(call('verifyEmailOtp', null, { ...request, code: wrongCode }));
  assert.equal((await call('verifyEmailOtp', null, { ...request, code })).verified, true);
  await assert.rejects(call('verifyEmailOtp', null, { ...request, code }));
});

test('people register and manage their profile', async () => {
  await assertSucceeds(setDoc(doc(worker, 'users/worker'), profile('Wanjiru', 'jobseeker')));
  await assertSucceeds(setDoc(doc(otherWorker, 'users/worker2'), profile('Otieno', 'jobseeker')));
  await assertSucceeds(setDoc(doc(employer, 'users/employer'), profile('Shop', 'employer')));
  await assertSucceeds(
    updateDoc(doc(worker, 'users/worker'), {
      name: 'Wanjiru K',
      skills: ['Cleaning'],
      bio: 'Hello',
      updatedAt: serverTimestamp(),
    }),
  );
  await assertSucceeds(
    updateDoc(doc(worker, 'users/worker'), { isAvailable: true, updatedAt: serverTimestamp() }),
  );
  await assertSucceeds(uploadBytes(ref(storageOf('worker'), 'profiles/worker/a.jpg'), ...image));
  await assertFails(getDoc(doc(employer, 'users/worker')));
  await assertFails(updateDoc(doc(worker, 'users/worker'), { isVerified: true }));
});

test('notification settings are saved and checked', async () => {
  const save = (radius) =>
    setDoc(
      doc(worker, 'users/worker'),
      {
        enableJobAlerts: false,
        enableStatusAlerts: true,
        preferredRadiusKm: radius,
        notificationSettings: {
          newJobs: false,
          applications: true,
          chat: true,
          payments: true,
          promotions: false,
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  await assertSucceeds(save(25));
  assert.equal((await read(worker, 'users/worker')).preferredRadiusKm, 25);
  await assertFails(save('far'));
  await assertFails(save(5000));
});

test('employers post jobs and signed-in people browse them', async () => {
  for (const id of ['job1', 'job2', 'job3']) await assertSucceeds(postJob(id));
  const openJobs = (db) =>
    getDocs(query(collection(db, 'jobs'), where('status', '==', 'open'), orderBy('createdAt', 'desc')));
  assert.equal((await assertSucceeds(openJobs(worker))).size, 3);
  await assertFails(openJobs(env.unauthenticatedContext().firestore()));
  await assertSucceeds(
    getDocs(
      query(collection(employer, 'jobs'), where('employerId', '==', 'employer'), orderBy('createdAt', 'desc')),
    ),
  );
  await assertFails(getDoc(doc(worker, 'jobLocations/job1')));
});

test('workers apply once, without inventing a badge or rating', async () => {
  await assertFails(apply(worker, 'worker', 'job1', { isVerified: true }));
  await assertFails(apply(worker, 'worker', 'job1', { workerRating: 5 }));
  await assertFails(apply(worker, 'worker', 'job1', { totalJobsCompleted: 50 }));
  await assertSucceeds(apply(worker, 'worker', 'job1'));
  await assertFails(apply(worker, 'worker', 'job1'));
  for (const id of ['job1', 'job2', 'job3']) {
    await assertSucceeds(apply(otherWorker, 'worker2', id));
  }
  const mine = await assertSucceeds(
    getDocs(
      query(collection(worker, 'applications'), where('workerId', '==', 'worker'), orderBy('appliedAt', 'desc')),
    ),
  );
  assert.equal(mine.size, 1);
});

test('admin approval gives the Verified badge', async () => {
  await assertSucceeds(uploadBytes(ref(storageOf('worker'), 'identity/worker/id.jpg'), ...image));
  const batch = writeBatch(worker);
  batch.set(
    doc(worker, 'identityVerifications/worker'),
    {
      userId: 'worker',
      idNumber: '12345678',
      idPhotoUrl: 'https://example.com/id.jpg',
      status: 'pending',
      submittedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  );
  batch.update(doc(worker, 'users/worker'), {
    verificationStatus: 'pending',
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());

  const review = { userId: 'worker', approved: true };
  await assert.rejects(call('reviewUserVerification', 'worker', review));
  await call('reviewUserVerification', 'admin', review, { admin: true });
  assert.equal((await read(worker, 'users/worker')).isVerified, true);
});

test('employers see their own applicants, with badges, and can decline', async () => {
  const applicants = (db, uid) =>
    getDocs(
      query(
        collection(db, 'applications'),
        where('jobId', '==', 'job1'),
        where('employerId', '==', uid),
        orderBy('appliedAt'),
      ),
    );
  const found = await assertSucceeds(applicants(employer, 'employer'));
  assert.deepEqual(
    found.docs.map((item) => [item.data().workerId, item.data().isVerified]),
    [
      ['worker', true],
      ['worker2', false],
    ],
  );
  await assertFails(applicants(otherWorker, 'employer'));
  await assertSucceeds(
    updateDoc(doc(employer, 'applications/job2_worker2'), {
      status: 'declined',
      declinedAt: serverTimestamp(),
    }),
  );
  await assertSucceeds(
    updateDoc(doc(employer, 'jobs/job2'), { status: 'cancelled', updatedAt: serverTimestamp() }),
  );
});

test('hiring declines the others and shares the pin with the hired worker', async () => {
  await hire('job1', 'worker');
  assert.equal((await read(worker, 'jobs/job1')).status, 'hired');
  assert.equal((await read(otherWorker, 'applications/job1_worker2')).status, 'declined');
  await assertSucceeds(getDoc(doc(worker, 'jobLocations/job1')));
  await assertFails(getDoc(doc(otherWorker, 'jobLocations/job1')));
});

test('chat works for the two participants only', async () => {
  const chatId = 'job1_worker';
  const chats = (db, uid) =>
    getDocs(
      query(
        collection(db, 'chats'),
        where('participantIds', 'array-contains', uid),
        orderBy('updatedAt', 'desc'),
      ),
    );
  const photo = (uid) => ref(storageOf(uid), `chat_attachments/${chatId}/1.jpg`);

  await assertSucceeds(sendMessage(employer, 'employer', chatId, 'Hello'));
  assert.equal((await assertSucceeds(chats(worker, 'worker'))).size, 1);
  assert.equal((await assertSucceeds(chats(employer, 'employer'))).size, 1);
  const unread = await assertSucceeds(
    getDocs(query(collection(worker, `chats/${chatId}/messages`), where('read', '==', false), limit(100))),
  );
  assert.equal(unread.size, 1);
  await assertSucceeds(updateDoc(unread.docs[0].ref, { read: true }));

  await assertSucceeds(uploadBytes(photo('worker'), ...image));
  const url = await assertSucceeds(getDownloadURL(photo('employer')));
  await assertSucceeds(sendMessage(worker, 'worker', chatId, '', url));

  await assertFails(chats(otherWorker, 'worker'));
  await assertFails(getDocs(collection(otherWorker, `chats/${chatId}/messages`)));
  await assertFails(getDownloadURL(photo('worker2')));
  await assertFails(
    uploadBytes(ref(storageOf('worker2'), `chat_attachments/${chatId}/2.jpg`), ...image),
  );
  await assertFails(
    uploadBytes(ref(storageOf('worker'), `chat_attachments/${chatId}/3.txt`), image[0], {
      contentType: 'text/plain',
    }),
  );
  await eventually(async () => {
    let types;
    await env.withSecurityRulesDisabled(async (context) => {
      const sent = await getDocs(collection(context.firestore(), 'notifications'));
      types = sent.docs.map((item) => item.data().data?.type);
    });
    return types.includes('chat_message');
  }, 'no chat notification was created');
});

test('check-in and check-out at the pin complete the job and pay the worker', async () => {
  await assert.rejects(
    call('recordCheckIn', 'worker', { jobId: 'job1', latitude: -1.3, longitude: 36.7 }),
  );
  await call('recordCheckIn', 'worker', { jobId: 'job1', ...PIN });
  await call('recordCheckOut', 'worker', { jobId: 'job1', ...PIN });
  assert.equal((await read(worker, 'jobs/job1')).status, 'completed');
  await eventually(
    async () => (await read(worker, 'wallets/worker'))?.balanceKES === 95,
    'the worker was not paid KES 95',
  );
  const history = await assertSucceeds(
    getDocs(
      query(
        collection(worker, 'transactions'),
        where('userId', '==', 'worker'),
        orderBy('createdAt', 'desc'),
        limit(50),
      ),
    ),
  );
  assert.ok(history.size > 0);
});

test('both sides rate each other and the average updates', async () => {
  const rate = (db, reviewerId, revieweeId, type, stars) =>
    setDoc(doc(db, `ratings/job1_${reviewerId}`), {
      jobId: 'job1',
      reviewerId,
      revieweeId,
      stars,
      comment: '',
      type,
      createdAt: serverTimestamp(),
    });
  await assertSucceeds(rate(employer, 'employer', 'worker', 'employer_to_worker', 4));
  await assertSucceeds(rate(worker, 'worker', 'employer', 'worker_to_employer', 5));
  await eventually(
    async () => (await read(worker, 'users/worker')).averageRating === 4,
    'the average rating did not update',
  );
});

test('a dispute freezes the payment until an admin resolves it', async () => {
  await hire('job3', 'worker2');
  await assertSucceeds(uploadBytes(ref(storageOf('worker2'), 'disputes/job3/worker2/1.jpg'), ...image));
  await call('fileDispute', 'worker2', {
    jobId: 'job3',
    applicationId: 'job3_worker2',
    reason: 'other',
    reasonLabel: 'Other',
    description: 'The gate was locked.',
    photoUrls: [],
  });
  assert.equal((await read(otherWorker, 'jobs/job3')).paymentStatus, 'frozen');

  const disputes = await assertSucceeds(
    getDocs(query(collection(admin, 'disputes'), orderBy('createdAt', 'desc'))),
  );
  const decision = {
    disputeId: disputes.docs[0].id,
    resolution: 'Pay the worker',
    releasePayment: true,
  };
  await assert.rejects(call('resolveDispute', 'worker2', decision));
  await call('resolveDispute', 'admin', decision, { admin: true });
  assert.equal((await read(otherWorker, 'wallets/worker2')).balanceKES, 95);
});

test('a job can be boosted', async () => {
  await postJob('job4');
  await call('initiateBoostPayment', 'employer', { jobId: 'job4', tier: 'Basic' });
  assert.equal((await read(employer, 'jobs/job4')).isBoosted, true);
});

test('signing out removes the push token and a profile can be deleted', async () => {
  const saveToken = (token) =>
    setDoc(
      doc(worker, 'users/worker'),
      { fcmToken: token, fcmTokenUpdatedAt: serverTimestamp() },
      { merge: true },
    );
  await assertSucceeds(saveToken('token'));
  await assertSucceeds(saveToken(deleteField()));
  assert.equal((await read(worker, 'users/worker')).fcmToken, undefined);
  await assertSucceeds(deleteDoc(doc(otherWorker, 'users/worker2')));
});
