'use strict';

process.env.GCLOUD_PROJECT = 'demo-kazi';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-kazi' });

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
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
  store.set(ref.path, merge ? { ...store.get(ref.path), ...data } : data);
}

function docRef(name, id) {
  const ref = { id, path: `${name}/${id}` };
  ref.get = async () => snapshot(ref);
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
  get: async (ref) => snapshot(ref),
  update: (ref, data) => write(ref, data, true),
  set: (ref, data, options) => write(ref, data, options?.merge),
};
db.runTransaction = async (callback) => callback(writer);
db.batch = () => ({ ...writer, commit: async () => {} });

const hireRequest = {
  jobId: 'job1',
  applicationId: 'job1_worker1',
  workerId: 'worker1',
  phone: '0712345678',
};
const employer = { auth: { uid: 'employer1', token: {} } };
const originalMock = process.env.MPESA_MOCK;

beforeEach(() => {
  nextId = 1;
  store = new Map([
    ['jobs/job1', { employerId: 'employer1', status: 'open', salaryKES: 1000 }],
    ['applications/job1_worker1', { jobId: 'job1', workerId: 'worker1', status: 'pending' }],
    ['applications/job1_worker2', { jobId: 'job1', workerId: 'worker2', status: 'pending' }],
  ]);
});

afterEach(() => {
  if (originalMock === undefined) delete process.env.MPESA_MOCK;
  else process.env.MPESA_MOCK = originalMock;
});

test('every export is a deployable function in africa-south1', () => {
  const entries = Object.entries(kazi);
  assert.ok(entries.length > 0);
  for (const [name, fn] of entries) {
    assert.deepEqual(fn.__endpoint?.region, ['africa-south1'], name);
  }
});

for (const name of ['sendEmailOtp', 'verifyEmailOtp']) {
  test(`${name} is callable and rejects an invalid email`, async () => {
    assert.ok(kazi[name].__endpoint.callableTrigger);
    await assert.rejects(kazi[name].run({ email: 'nope' }, {}), {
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

    await assert.rejects(kazi.mockHireApplicant.run(hireRequest, employer), {
      code: 'failed-precondition',
      message: 'Demo payments are disabled.',
    });
    assert.deepEqual(store, before);
  });
}

test('demo hiring escrows the job when MPESA_MOCK is true', async () => {
  process.env.MPESA_MOCK = 'true';

  const result = await kazi.mockHireApplicant.run(hireRequest, employer);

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
  await assert.rejects(kazi.mockHireApplicant.run(hireRequest, {}), {
    code: 'unauthenticated',
  });
  await assert.rejects(
    kazi.mockHireApplicant.run(hireRequest, { auth: { uid: 'someone', token: {} } }),
    { code: 'permission-denied' },
  );
});
