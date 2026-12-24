'use strict';

process.env.GCLOUD_PROJECT = 'demo-kazi';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-kazi' });

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const admin = require('firebase-admin');
const kazi = require('../index.js');

// index.js shares this Firestore instance, so replacing its methods keeps every
// test in memory and off the network.
const db = admin.firestore();
let store;
let nextId;

function snapshot(ref) {
  const data = store.get(ref.path);
  return { id: ref.id, ref, exists: data !== undefined, data: () => data };
}

function write(ref, data, merge) {
  const next = merge ? { ...store.get(ref.path) } : {};
  for (const [key, value] of Object.entries(data)) {
    const transform = value?.constructor?.name;
    if (transform === 'DeleteTransform') delete next[key];
    else if (transform === 'NumericIncrementTransform') {
      next[key] = (next[key] || 0) + value.operand;
    } else next[key] = value;
  }
  store.set(ref.path, next);
}

function docRef(name, id) {
  const ref = { id, path: `${name}/${id}` };
  ref.get = async () => snapshot(ref);
  ref.set = async (data, options) => write(ref, data, options?.merge);
  ref.update = async (data) => write(ref, data, true);
  return ref;
}

function query(name, filters = []) {
  return {
    where: (field, op, value) => query(name, [...filters, { field, op, value }]),
    get: async () => ({
      docs: [...store.keys()]
        .filter((path) => path.startsWith(`${name}/`))
        .map((path) => snapshot(docRef(name, path.slice(name.length + 1))))
        .filter((doc) =>
          filters.every(({ field, op, value }) => {
            if (op === '==') return doc.data()[field] === value;
            if (op === 'in') return value.includes(doc.data()[field]);
            throw new Error(`Unsupported operator ${op}`);
          }),
        ),
    }),
  };
}

db.collection = (name) => ({
  ...query(name),
  doc: (id = `auto-${nextId++}`) => docRef(name, id),
  add: async (data) => {
    const ref = docRef(name, `auto-${nextId++}`);
    write(ref, data);
    return ref;
  },
});
const writer = {
  update: (ref, data) => write(ref, data, true),
  set: (ref, data, options) => write(ref, data, options?.merge),
};
db.runTransaction = async (callback) => {
  let hasWritten = false;
  return callback({
    get: async (target) => {
      // Firestore rejects this too.
      assert.ok(!hasWritten, 'transactions must read before they write');
      return target.path ? snapshot(target) : target.get();
    },
    update: (...args) => {
      hasWritten = true;
      writer.update(...args);
    },
    set: (...args) => {
      hasWritten = true;
      writer.set(...args);
    },
  });
};
db.batch = () => ({ ...writer, commit: async () => {} });

const hireRequest = {
  jobId: 'job1',
  applicationId: 'job1_worker1',
  workerId: 'worker1',
  phone: '0712345678',
};
const employer = { auth: { uid: 'employer1', token: {} } };
const call = (fn, data, { auth } = {}) => fn.run({ data, auth });
const originalEnv = { ...process.env };
const originalAxios = { get: axios.get, post: axios.post };

beforeEach(() => {
  nextId = 1;
  store = new Map([
    ['jobs/job1', { employerId: 'employer1', status: 'open', salaryKES: 1000 }],
    ['applications/job1_worker1', { jobId: 'job1', workerId: 'worker1', status: 'pending' }],
    ['applications/job1_worker2', { jobId: 'job1', workerId: 'worker2', status: 'pending' }],
  ]);
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
  Object.assign(axios, originalAxios);
});

test('every export is a deployable function in the right region', () => {
  const entries = Object.entries(kazi);
  assert.ok(entries.length > 0);
  for (const [name, fn] of entries) {
    // africa-south1 has no 1st generation support, so v1 functions cannot deploy.
    assert.equal(fn.__endpoint?.platform, 'gcfv2', name);
    // The app only calls africa-south1. The scheduled check is never called.
    const region = name === 'flagStuckWithdrawals' ? 'europe-west1' : 'africa-south1';
    assert.deepEqual(fn.__endpoint?.region, [region], name);
  }
});

test('each function only gets the secrets it needs', () => {
  const secretsOf = (name) =>
    (kazi[name].__endpoint.secretEnvironmentVariables || []).map((secret) => secret.key);
  const daraja = ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET'];
  const expected = {
    initiateSTKPush: [...daraja, 'MPESA_PASSKEY'],
    checkHirePayment: [...daraja, 'MPESA_PASSKEY'],
    initiateBoostPayment: [...daraja, 'MPESA_PASSKEY'],
    initiateB2CPayout: [...daraja, 'MPESA_B2C_SECURITY_CREDENTIAL'],
    sendEmailOtp: ['SMTP_PASSWORD'],
  };
  for (const name of Object.keys(kazi)) assert.deepEqual(secretsOf(name), expected[name] || [], name);
});

for (const name of ['sendEmailOtp', 'verifyEmailOtp']) {
  test(`${name} is callable and rejects an invalid email`, async () => {
    assert.ok(kazi[name].__endpoint.callableTrigger);
    await assert.rejects(call(kazi[name], { email: 'nope' }, {}), {
      code: 'invalid-argument',
      message: 'Enter a valid email address.',
    });
  });
}

for (const value of [undefined, '', 'false', '1']) {
  test(`demo hiring is refused when MPESA_MOCK is ${JSON.stringify(value)}`, async () => {
    if (value === undefined) delete process.env.MPESA_MOCK;
    else process.env.MPESA_MOCK = value;
    const before = structuredClone(store);

    await assert.rejects(call(kazi.mockHireApplicant, hireRequest, employer), {
      code: 'failed-precondition',
      message: 'Demo payments are disabled.',
    });
    assert.deepEqual(store, before);
  });
}

test('demo hiring escrows the job when MPESA_MOCK is true', async () => {
  process.env.MPESA_MOCK = 'true';

  const result = await call(kazi.mockHireApplicant, hireRequest, employer);

  assert.equal(result.status, 'mock_completed');
  assert.equal(store.get('jobs/job1').status, 'hired');
  assert.equal(store.get('jobs/job1').hiredWorkerId, 'worker1');
  assert.equal(store.get('applications/job1_worker1').status, 'accepted');
  assert.equal(store.get('applications/job1_worker2').status, 'declined');
  const payment = store.get(`transactions/${result.transactionId}`);
  assert.equal(payment.status, 'escrowed');
  assert.equal(payment.isDemo, true);
});

test('demo hiring still requires sign-in and job ownership', async () => {
  process.env.MPESA_MOCK = 'true';
  await assert.rejects(call(kazi.mockHireApplicant, hireRequest, {}), {
    code: 'unauthenticated',
  });
  await assert.rejects(
    call(kazi.mockHireApplicant, hireRequest, { auth: { uid: 'someone', token: {} } }),
    { code: 'permission-denied' },
  );
});

// --- Live M-Pesa flow, with Daraja replaced by stubs ---

let requests;

function goLive(handlers = {}) {
  Object.assign(process.env, {
    MPESA_MOCK: 'false',
    MPESA_CONSUMER_KEY: 'key',
    MPESA_CONSUMER_SECRET: 'secret',
    MPESA_SHORTCODE: '174379',
    MPESA_PASSKEY: 'passkey',
    MPESA_CALLBACK_URL: 'https://example.test/mpesaCallback',
    MPESA_B2C_SHORTCODE: '600000',
    MPESA_B2C_INITIATOR: 'init',
    MPESA_B2C_SECURITY_CREDENTIAL: 'cred',
    MPESA_B2C_RESULT_URL: 'https://example.test/result',
    MPESA_B2C_TIMEOUT_URL: 'https://example.test/timeout',
  });
  requests = {};
  axios.get = async () => ({ data: { access_token: 'token' } });
  axios.post = async (url, body) => {
    const kind = url.includes('stkpushquery') ? 'query' : url.includes('b2c') ? 'b2c' : 'stk';
    requests[kind] = body;
    if (handlers[kind]) return handlers[kind](body);
    if (kind === 'stk') return { data: { ResponseCode: '0', CheckoutRequestID: 'ws_1' } };
    if (kind === 'b2c') return { data: { ConversationID: 'conv_1' } };
    throw new Error('Unexpected query');
  };
}

const mpesaError = (errorCode) =>
  Object.assign(new Error('HTTP 500'), {
    response: { status: 500, data: { errorCode, errorMessage: errorCode } },
  });

async function post(fn, url, body) {
  const query = Object.fromEntries(new URL(url).searchParams);
  let status;
  const res = {
    status: (code) => {
      status = code;
      return res;
    },
    json: () => res,
  };
  await fn({ method: 'POST', query, body, headers: {} }, res);
  return status;
}

const stkBody = ({ code = 0, amount = 1100, checkout = 'ws_1' } = {}) => ({
  Body: {
    stkCallback: {
      CheckoutRequestID: checkout,
      ResultCode: code,
      ResultDesc: 'desc',
      CallbackMetadata: {
        Item: [
          { Name: 'Amount', Value: amount },
          { Name: 'MpesaReceiptNumber', Value: 'RCPT1' },
        ],
      },
    },
  },
});

const hire = () => call(kazi.initiateSTKPush, hireRequest, employer);
const job = () => store.get('jobs/job1');
const tx = (id) => store.get(`transactions/${id}`);

test('a live hire waits for payment, then escrows once', async () => {
  goLive();
  const { status, transactionId } = await hire();
  assert.equal(status, 'pending');
  assert.equal(job().status, 'payment_pending');

  assert.equal(await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody()), 200);
  assert.equal(job().status, 'hired');
  assert.equal(job().pendingTransactionId, undefined);
  assert.equal(tx(transactionId).status, 'escrowed');
  assert.equal(tx(transactionId).mpesaReceiptNumber, 'RCPT1');

  // A repeated or contradictory callback must not undo the hire.
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody({ code: 1032 }));
  assert.equal(job().status, 'hired');
  assert.equal(tx(transactionId).status, 'escrowed');
});

test('tampered job amounts are ignored when charging and paying out', async () => {
  goLive();
  Object.assign(job(), { employerPaysKES: 1, workerEarnsKES: 100000, platformFeeKES: 0 });
  await hire();
  assert.equal(requests.stk.Amount, 1100);

  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody());
  assert.equal(job().workerEarnsKES, 950);
  Object.assign(job(), { workStatus: 'in_progress', workerEarnsKES: 100000 });
  const released = await call(kazi.processJobPayment, { jobId: 'job1' }, employer);
  assert.equal(released.amount, 950);
  assert.equal(store.get('wallets/worker1').balanceKES, 950);
});

test('jobs without a valid salary cannot be charged', async () => {
  goLive();
  job().salaryKES = 'abc';
  await assert.rejects(hire(), { code: 'failed-precondition' });
  assert.equal(job().status, 'open');
});

test('forged callbacks are refused even with a known checkout ID', async () => {
  goLive();
  const { transactionId } = await hire();
  const hash = tx(transactionId).callbackTokenHash;
  assert.ok(!JSON.stringify(tx(transactionId)).includes(
    new URL(requests.stk.CallBackURL).searchParams.get('token'),
  ));
  for (const search of ['', `?tx=${transactionId}`, `?tx=${transactionId}&token=${hash}`, '?tx=nope&token=x']) {
    const url = `https://example.test/mpesaCallback${search}`;
    assert.equal(await post(kazi.mpesaCallback, url, stkBody()), 403, search);
  }
  assert.equal(job().status, 'payment_pending');
});

test('a callback for another checkout or without a result is refused', async () => {
  goLive();
  await hire();
  const url = requests.stk.CallBackURL;
  assert.equal(await post(kazi.mpesaCallback, url, stkBody({ checkout: 'ws_other' })), 400);
  assert.equal(await post(kazi.mpesaCallback, url, stkBody({ code: null })), 400);
  assert.equal(job().status, 'payment_pending');
});

test('underpayment is flagged and does not hire', async () => {
  goLive();
  const { transactionId } = await hire();
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody({ amount: 1 }));
  assert.equal(tx(transactionId).status, 'needs_review');
  assert.equal(job().status, 'payment_pending');
  assert.ok(store.has(`adminAlerts/payment_${transactionId}`));
});

test('a cancelled prompt reopens the job', async () => {
  goLive();
  const { transactionId } = await hire();
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody({ code: 1032 }));
  assert.equal(job().status, 'open');
  assert.equal(store.get('applications/job1_worker1').status, 'pending');
  assert.equal(tx(transactionId).status, 'failed');
});

test('money that arrives after the job is gone is flagged for refund', async () => {
  goLive();
  const { transactionId } = await hire();
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody({ code: 1037 }));
  job().status = 'cancelled';
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody());
  assert.equal(job().status, 'cancelled');
  assert.equal(tx(transactionId).status, 'needs_review');
  assert.equal(tx(transactionId).receivedAmount, 1100);
});

test('a rejected prompt reopens the job but a timeout keeps waiting', async () => {
  goLive({ stk: () => Promise.reject(mpesaError('400.002.02')) });
  await assert.rejects(hire(), { code: 'internal' });
  assert.equal(job().status, 'open');

  goLive({ stk: () => Promise.reject(new Error('timeout')) });
  assert.equal((await hire()).status, 'pending');
  assert.equal(job().status, 'payment_pending');
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody());
  assert.equal(job().status, 'hired');
});

for (const [name, query, expected] of [
  ['paid', () => ({ data: { ResultCode: '0' } }), 'escrowed'],
  ['cancelled', () => ({ data: { ResultCode: '1032' } }), 'failed'],
  ['still processing', () => ({ data: { ResultCode: '4999' } }), 'pending'],
  ['no answer yet', () => Promise.reject(mpesaError('500.001.1001')), 'pending'],
]) {
  test(`checkHirePayment settles a lost callback: ${name}`, async () => {
    goLive({ query });
    const { transactionId } = await hire();
    const check = (caller) => call(kazi.checkHirePayment, { transactionId }, caller);
    assert.deepEqual(await check(employer), { status: expected });
    await assert.rejects(check({ auth: { uid: 'other', token: {} } }), { code: 'not-found' });
  });
}

test('a callback after checkHirePayment still records the receipt', async () => {
  goLive({ query: () => ({ data: { ResultCode: '0' } }) });
  const { transactionId } = await hire();
  await call(kazi.checkHirePayment, { transactionId }, employer);
  assert.equal(tx(transactionId).mpesaReceiptNumber, null);
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody());
  assert.equal(tx(transactionId).mpesaReceiptNumber, 'RCPT1');
});

test('a job is paid out once, even when a dispute re-releases it', async () => {
  goLive();
  await hire();
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody());
  job().workStatus = 'in_progress';
  await call(kazi.processJobPayment, { jobId: 'job1' }, employer);
  store.set('disputes/d1', { jobId: 'job1', reporterId: 'worker1', reportedId: 'employer1' });
  await call(kazi.resolveDispute,
    { disputeId: 'd1', resolution: 'pay', releasePayment: true },
    { auth: { uid: 'admin', token: { admin: true, firebase: { sign_in_second_factor: 'totp' } } } },
  );
  assert.equal(store.get('wallets/worker1').balanceKES, 950);
  assert.equal(job().paymentStatus, 'released');
});

test('demo escrow cannot become real wallet money', async () => {
  process.env.MPESA_MOCK = 'true';
  await hire();
  assert.equal(job().status, 'hired');
  job().workStatus = 'in_progress';
  goLive();
  await assert.rejects(call(kazi.processJobPayment, { jobId: 'job1' }, employer), {
    code: 'failed-precondition',
  });
  assert.equal(store.has('wallets/worker1'), false);
});

const withdraw = () =>
  call(kazi.initiateB2CPayout,
    { amount: 500, phone: '0712345678' },
    { auth: { uid: 'worker1', token: {} } },
  );
const wallet = () => store.get('wallets/worker1');

test('withdrawal callbacks need the secret and apply once', async () => {
  goLive();
  store.set('wallets/worker1', { balanceKES: 950 });
  const { transactionId } = await withdraw();
  const failure = { Result: { ConversationID: 'conv_1', ResultCode: 1, ResultDesc: 'no' } };
  const forged = `https://example.test/timeout?tx=${transactionId}&token=x`;
  assert.equal(await post(kazi.mpesaB2CTimeout, forged, failure), 403);
  assert.equal(wallet().balanceKES, 450);

  assert.equal(await post(kazi.mpesaB2CResult, requests.b2c.ResultURL, failure), 200);
  await post(kazi.mpesaB2CTimeout, requests.b2c.QueueTimeOutURL, failure);
  assert.equal(wallet().balanceKES, 950);
  assert.equal(wallet().pendingWithdrawal, 0);
});

test('an unknown withdrawal outcome is not refunded', async () => {
  goLive({ b2c: () => Promise.reject(new Error('timeout')) });
  store.set('wallets/worker1', { balanceKES: 950 });
  assert.equal((await withdraw()).status, 'processing');
  assert.equal(wallet().balanceKES, 450);
  await post(kazi.mpesaB2CResult, requests.b2c.ResultURL, { Result: { ResultCode: 0 } });
  assert.equal(wallet().balanceKES, 450);
  assert.equal(wallet().totalWithdrawnKES, 500);
});

test('boosts activate only after payment', async () => {
  goLive();
  const { transactionId } = await call(kazi.initiateBoostPayment,
    { jobId: 'job1', tier: 'Basic', phone: '0712345678' },
    employer,
  );
  assert.equal(job().isBoosted, undefined);
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody({ amount: 50 }));
  assert.equal(job().isBoosted, true);
  assert.equal(tx(transactionId).status, 'completed');
});

test('getChatPartner shares only a name and photo, and only within the chat', async () => {
  store.set('chats/c1', { employerId: 'employer1', workerId: 'worker1' });
  store.set('users/worker1', {
    name: 'Achieng', photoUrl: 'photo', phone: '0712', email: 'a@b.c', lat: 1, lng: 2,
  });
  store.set('users/employer1', { name: 'Shop' });
  const as = (uid, chatId = 'c1') =>
    call(kazi.getChatPartner, { chatId }, { auth: { uid, token: {} } });

  assert.deepEqual(await as('employer1'), { name: 'Achieng', photoUrl: 'photo' });
  assert.deepEqual(await as('worker1'), { name: 'Shop', photoUrl: '' });
  await assert.rejects(as('stranger'), { code: 'permission-denied' });
  await assert.rejects(as('employer1', 'missing'), { code: 'permission-denied' });
  await assert.rejects(call(kazi.getChatPartner, { chatId: 'c1' }, {}), { code: 'unauthenticated' });
});

// --- Check-in and check-out against the private pin ---

const centre = { latitude: -1.3167, longitude: 36.7167 };
const pin = { latitude: -1.35, longitude: 36.7 }; // about 4 km from the centre
const atWork = { auth: { uid: 'worker1', token: {} } };

function hiredJob(withPin) {
  Object.assign(job(), { status: 'hired', hiredWorkerId: 'worker1', location: centre });
  if (withPin) store.set('jobLocations/job1', { location: pin });
}
const checkIn = (at) => call(kazi.recordCheckIn, { jobId: 'job1', ...at }, atWork);
const checkOut = (at) => call(kazi.recordCheckOut, { jobId: 'job1', ...at }, atWork);

test('check-in and check-out use the pin, not the neighborhood centre', async () => {
  goLive();
  await hire();
  await post(kazi.mpesaCallback, requests.stk.CallBackURL, stkBody());
  hiredJob(true);

  await assert.rejects(checkIn(centre), (error) => {
    assert.equal(error.code, 'failed-precondition');
    assert.doesNotMatch(error.message, /has not added/);
    return true;
  });
  assert.equal((await checkIn(pin)).status, 'in_progress');
  await assert.rejects(checkOut(centre), { code: 'failed-precondition' });
  assert.equal((await checkOut(pin)).status, 'completed');
  assert.equal(store.get('wallets/worker1').balanceKES, 950);
});

test('older jobs without a pin fall back to the centre and explain why', async () => {
  hiredJob(false);
  await assert.rejects(checkIn(pin), /has not added the exact location yet/);
  assert.equal((await checkIn(centre)).status, 'in_progress');
});

for (const approved of [true, false]) {
  test(`an identity review sets the Verified badge to ${approved}`, async () => {
    const reviewer = { auth: { uid: 'admin1', token: { admin: true, firebase: { sign_in_second_factor: 'totp' } } } };
    store.set('users/worker1', { verificationStatus: 'pending', isVerified: !approved });
    store.set('applications/job2_worker1', { workerId: 'worker1', status: 'declined' });

    await call(kazi.reviewUserVerification, { userId: 'worker1', approved }, reviewer);

    const user = store.get('users/worker1');
    assert.equal(user.isVerified, approved);
    assert.equal(user.verificationStatus, approved ? 'verified' : 'rejected');
    // The employer sees the badge copied onto the application.
    assert.equal(store.get('applications/job1_worker1').isVerified, approved);
    assert.equal(store.get('applications/job1_worker2').isVerified, undefined);
    assert.equal(store.get('applications/job2_worker1').isVerified, undefined);
  });
}

for (const status of ['released', 'refunded', 'closed']) {
  test(`a late callback does not reopen a payment that is ${status}`, async () => {
    goLive();
    const { transactionId } = await hire();
    const url = requests.stk.CallBackURL;
    Object.assign(tx(transactionId), { status });
    Object.assign(job(), { status: 'cancelled' });

    assert.equal(await post(kazi.mpesaCallback, url, stkBody()), 200);

    assert.equal(tx(transactionId).status, status);
    assert.equal(tx(transactionId).mpesaReceiptNumber, 'RCPT1');
    assert.equal(store.get(`adminAlerts/payment_${transactionId}`), undefined);
  });
}

test('an admin without two-step sign-in is refused', async () => {
  const review = { userId: 'worker1', approved: true };
  for (const firebase of [undefined, {}, { sign_in_provider: 'password' }]) {
    await assert.rejects(
      call(kazi.reviewUserVerification, review, { auth: { uid: 'a', token: { admin: true, firebase } } }),
      { code: 'permission-denied' },
    );
  }
});
