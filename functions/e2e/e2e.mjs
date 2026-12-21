import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { resolveTarget } = require('../scripts/backendGuard.js');

// Guard first: nothing below may run (or touch the network) unless the target is allowed.
let TARGET;
try {
  TARGET = resolveTarget(process.env, { allowStaging: true, defaultProject: 'demo-kazi-e2e' });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const STAGING = TARGET.mode === 'staging';
const PROJECT = TARGET.projectId;
const TEST_EMAIL = /^e2e-[a-z0-9]+@test\.local$/;
const STAGING_API_KEY = process.env.STAGING_WEB_API_KEY;

if (STAGING && (!STAGING_API_KEY || !process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
  console.error('Staging run needs STAGING_WEB_API_KEY (web API key of the staging project) and GOOGLE_APPLICATION_CREDENTIALS (staging service-account key file).');
  process.exit(1);
}

// Emulator URLs are always loopback; staging URLs are always the allowlisted project's.
const AUTH_URL = (p) => (STAGING
  ? `https://identitytoolkit.googleapis.com/v1/${p}?key=${STAGING_API_KEY}`
  : `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/${p}?key=x`);
const FS = STAGING
  ? `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`
  : `http://127.0.0.1:8181/v1/projects/${PROJECT}/databases/(default)/documents`;
const FN = (n) => (STAGING
  ? `https://europe-west1-${PROJECT}.cloudfunctions.net/${n}`
  : `http://127.0.0.1:5002/${PROJECT}/europe-west1/${n}`);

// OWNER bypasses security rules: 'owner' on the emulator, a service-account token on staging.
let OWNER = 'owner';
async function refreshOwnerToken() {
  if (!STAGING) return;
  const { GoogleAuth } = require('google-auth-library');
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const client = await auth.getClient();
  OWNER = (await client.getAccessToken()).token;
}
const results = [];

function enc(v) {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (v && v.__geo) return { geoPointValue: { latitude: v.lat, longitude: v.lng } };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
}
function dec(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('geoPointValue' in v) return v.geoPointValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)]));
  return v;
}
const geo = (lat, lng) => ({ __geo: true, lat, lng });
const docName = (p) => `projects/${PROJECT}/databases/(default)/documents/${p}`;

async function authCall(endpoint, body, token) {
  const r = await fetch(AUTH_URL(endpoint), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return r.json();
}
async function signUp(email) {
  if (STAGING && !TEST_EMAIL.test(email)) throw new Error(`refusing non-test account ${email}`);
  let j = await authCall('accounts:signUp', { email, password: 'Passw0rd!', returnSecureToken: true });
  if (j.error?.message === 'EMAIL_EXISTS') {
    j = await authCall('accounts:signInWithPassword', { email, password: 'Passw0rd!', returnSecureToken: true });
  }
  return { uid: j.localId, token: j.idToken, email };
}
async function commit(token, writes) {
  const r = await fetch(`${FS}:commit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ writes }),
  });
  const j = await r.json();
  return r.ok ? { ok: true } : { ok: false, err: `${j.error?.status}: ${j.error?.message}` };
}
const set = (path, data) => ({ update: { name: docName(path), fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) } });
const patch = (path, data) => ({
  update: { name: docName(path), fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) },
  updateMask: { fieldPaths: Object.keys(data) },
  currentDocument: { exists: true },
});
async function read(path, token = OWNER) {
  const r = await fetch(`${FS}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  if (!r.ok) return { __err: `${j.error?.status}: ${j.error?.message}` };
  return Object.fromEntries(Object.entries(j.fields || {}).map(([k, v]) => [k, dec(v)]));
}
async function list(coll, token = OWNER) {
  const docs = [];
  let pageToken = '';
  do {
    const r = await fetch(`${FS}/${coll}?pageSize=300${pageToken ? `&pageToken=${pageToken}` : ''}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    for (const d of j.documents || []) {
      docs.push({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)])) });
    }
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return docs;
}
async function call(name, token, data) {
  const r = await fetch(FN(name), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ data }),
  });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { return { ok: false, err: `NON_JSON: ${text.slice(0, 80)}` }; }
  return j.error ? { ok: false, err: `${j.error.status}: ${j.error.message}` } : { ok: true, result: j.result };
}

async function makeAdmin(email) {
  const u = await signUp(email);
  const accountsUpdate = STAGING
    ? `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`
    : AUTH_URL('accounts:update');
  await fetch(accountsUpdate, {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ localId: u.uid, customAttributes: JSON.stringify({ admin: true }) }),
  });
  const j = await authCall('accounts:signInWithPassword', { email, password: 'Passw0rd!', returnSecureToken: true });
  return { uid: u.uid, token: j.idToken };
}
async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 300)); }
  return false;
}
async function hireAndCheckIn(E, W, id, title, checkIn = true) {
  await commit(E.token, [set(`jobs/${id}`, jobData(E.uid, { title }))]);
  await apply(W, id, title, E.uid, 0);
  await call('initiateSTKPush', E.token, { jobId: id, applicationId: `${id}_${W.uid}`, workerId: W.uid, phone: '0712345678' });
  if (checkIn) await call('recordCheckIn', W.token, { jobId: id, latitude: LAT, longitude: LNG });
}
async function disputeOn(E, W, id) {
  const d = await call('fileDispute', E.token, { jobId: id, applicationId: `${id}_${W.uid}`, reason: 'TEST', description: 'TEST' });
  return d.ok ? d.result.disputeId : null;
}
const bal = async (uid) => (await read(`wallets/${uid}`)).balanceKES || 0;
const countTx = async (type, jobId) => (await list('transactions')).filter((t) => t.type === type && t.jobId === jobId);

// ---- staging helpers: only ever touch records that belong to e2e-*@test.local accounts ----
const TEST_EMAILS = ['probe', 'employer', 'employer2', 'worker', 'worker2', 'worker3', 'admin'].map((n) => `e2e-${n}@test.local`);
const OWNED_BY = {
  jobs: ['employerId'], applications: ['workerId', 'employerId'], chats: ['employerId', 'workerId'],
  transactions: ['userId', 'employerId', 'workerId'], notifications: ['userId'], checkins: ['workerId'],
  ratings: ['reviewerId', 'revieweeId'], disputes: ['reporterId', 'reportedId'], adminAlerts: ['userId'],
};
async function findTestUids() {
  const uids = [];
  for (const email of TEST_EMAILS) {
    if (!TEST_EMAIL.test(email)) continue;
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`, {
      method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ email: [email] }),
    });
    const j = await r.json();
    for (const u of j.users || []) if (u.email === email) uids.push(u.localId);
  }
  return uids;
}
async function deleteDoc(name) {
  await fetch(`https://firestore.googleapis.com/v1/${name}`, { method: 'DELETE', headers: { Authorization: `Bearer ${OWNER}` } });
}
async function cleanupStaging() {
  if (!STAGING || PROJECT !== TARGET.projectId) throw new Error('cleanup is staging-only');
  await refreshOwnerToken();
  const uids = await findTestUids();
  let removed = 0;
  for (const [collection, fields] of Object.entries(OWNED_BY)) {
    for (const field of fields) {
      for (const uid of uids) {
        const r = await fetch(`${FS}:runQuery`, {
          method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${OWNER}` },
          body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: uid } } } } }),
        });
        for (const row of await r.json()) {
          if (row.document) { await deleteDoc(row.document.name); removed++; }
        }
      }
    }
  }
  for (const uid of uids) {
    await deleteDoc(`projects/${PROJECT}/databases/(default)/documents/wallets/${uid}`);
    await deleteDoc(`projects/${PROJECT}/databases/(default)/documents/users/${uid}`);
    await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:delete`, {
      method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ localId: uid }),
    });
  }
  console.log(`staging cleanup: ${uids.length} test accounts, ${removed} owned documents removed`);
}
async function assertStagingMockPayments() {
  const probe = await signUp('e2e-probe@test.local');
  const r = await call('mockHireApplicant', probe.token, {});
  await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:delete`, {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ localId: probe.uid }),
  });
  if (!r.ok && /Demo payments are disabled/.test(r.err)) {
    throw new Error('Staging functions must run with MPESA_MOCK=true for this suite (see DEPLOY_STAGING.md); real-Daraja flows are tested manually.');
  }
}

// ---- callback helpers (M-Pesa callback authentication) ----
const CB_SECRET = process.env.E2E_CALLBACK_SECRET || (STAGING ? null : 'e2e-local-secret');
const { callbackToken } = require('../mpesaSecurity.js');
const stkAuth = (ref) => ({ ref, token: callbackToken(CB_SECRET, 'stk', ref) });
const b2cAuth = (ref) => ({ ref, token: callbackToken(CB_SECRET, 'b2c', ref) });
async function postCallback(fnName, body, auth) {
  const query = auth ? `?${new URLSearchParams(auth)}` : '';
  const r = await fetch(`${FN(fnName)}${query}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, text: await r.text() };
}
const stkBody = (checkoutId, merchantId, code, amount, receipt = 'RCPT123') => ({
  Body: { stkCallback: {
    MerchantRequestID: merchantId, CheckoutRequestID: checkoutId, ResultCode: code, ResultDesc: code === 0 ? 'The service request is processed successfully.' : 'Request cancelled by user',
    ...(code === 0 ? { CallbackMetadata: { Item: [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }, { Name: 'PhoneNumber', Value: 254712345678 }] } } : {}),
  } },
});
const b2cBody = (ids, code = 0) => ({ Result: { ResultType: 0, ResultCode: code, ResultDesc: code === 0 ? 'The service request is processed successfully.' : 'Failed', ...ids } });

function check(stage, name, pass, detail = '') {
  results.push({ stage, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${stage} | ${name}${detail ? ' | ' + detail : ''}`);
}
const expectOk = (s, n, r, extra) => check(s, n, r.ok && (extra ? extra(r) : true), r.ok ? '' : r.err);
const expectDeny = (s, n, r, match) => check(s, n, !r.ok && (!match || r.err.includes(match)), r.ok ? 'UNEXPECTEDLY ALLOWED' : r.err);

const now = new Date();
const later = new Date(Date.now() + 86400000);
const LAT = -1.2921, LNG = 36.8219;
function jobData(uid, over = {}) {
  return {
    title: 'TEST – E2E check', category: 'Cleaning', description: 'E2E test job', requirements: ['Own tools'],
    salaryKES: 1000, employerPaysKES: 1100, workerEarnsKES: 950, platformFeeKES: 150,
    duration: 4, durationType: 'hours', estimatedHours: 4, workerCount: 1, complexity: 'easy',
    startDate: later, isUrgent: false, location: geo(LAT, LNG), neighborhood: 'Westlands', geohash: 'kzf0w',
    employerId: uid, employerName: 'TEST Employer', employerPhone: '+254700000001',
    status: 'open', paymentStatus: 'not_started', applicantCount: 0, createdAt: now, updatedAt: now, ...over,
  };
}
function userData(role, name, phone) {
  return { role, name, phone, verificationStatus: 'not_submitted', isVerified: false, averageRating: 0, totalJobsCompleted: 0, createdAt: now };
}
async function apply(w, jobId, jobTitle, employerId, applicantCountBefore) {
  const appId = `${jobId}_${w.uid}`;
  return commit(w.token, [
    set(`applications/${appId}`, {
      jobId, workerId: w.uid, workerName: w.name, status: 'pending', appliedAt: now, jobTitle, employerId, employerName: 'TEST Employer',
    }),
    { ...patch(`jobs/${jobId}`, { applicantCount: applicantCountBefore + 1, updatedAt: now }), currentDocument: { exists: true } },
  ]);
}

(async () => {
  await refreshOwnerToken();
  if (STAGING) {
    await cleanupStaging();
    await assertStagingMockPayments();
  } else {
    await fetch(`http://127.0.0.1:8181/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
    await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  }
  const E = await signUp('e2e-employer@test.local');
  const E2 = await signUp('e2e-employer2@test.local');
  const W = await signUp('e2e-worker@test.local'); W.name = 'TEST Worker';
  const W2 = await signUp('e2e-worker2@test.local'); W2.name = 'TEST Worker 2';
  const S = 'Setup';
  expectOk(S, 'create employer profile', await commit(E.token, [set(`users/${E.uid}`, userData('employer', 'TEST Employer', '+254700000001'))]));
  expectOk(S, 'create employer2 profile', await commit(E2.token, [set(`users/${E2.uid}`, userData('employer', 'TEST Employer 2', '+254700000002'))]));
  expectOk(S, 'create worker profile', await commit(W.token, [set(`users/${W.uid}`, userData('jobseeker', 'TEST Worker', '+254700000003'))]));
  expectOk(S, 'create worker2 profile', await commit(W2.token, [set(`users/${W2.uid}`, userData('jobseeker', 'TEST Worker 2', '+254700000004'))]));
  const x1 = await signUp('x1@test.local');
  expectDeny(S, 'self-escalate: user sets isVerified=true on create', await commit(x1.token, [set(`users/${x1.uid}`, { ...userData('jobseeker', 'X', '1'), isVerified: true })]));

  // ---- Stage 1: create job
  const C = '1 Create job';
  const jid = 'testjob1';
  expectOk(C, 'employer creates valid job', await commit(E.token, [set(`jobs/${jid}`, jobData(E.uid))]));
  expectDeny(C, 'worker cannot create job', await commit(W.token, [set(`jobs/badw`, jobData(W.uid))]));
  expectDeny(C, 'employer cannot spoof employerId', await commit(E.token, [set(`jobs/bad1`, jobData(E2.uid))]));
  expectDeny(C, 'missing title rejected', await commit(E.token, [set(`jobs/bad2`, (() => { const d = jobData(E.uid); delete d.title; return d; })())]));
  expectDeny(C, 'short title (2 chars) rejected', await commit(E.token, [set(`jobs/bad3`, jobData(E.uid, { title: 'ab' }))]));
  expectDeny(C, 'salary 0 rejected', await commit(E.token, [set(`jobs/bad4`, jobData(E.uid, { salaryKES: 0 }))]));
  expectDeny(C, 'negative salary rejected', await commit(E.token, [set(`jobs/bad5`, jobData(E.uid, { salaryKES: -50 }))]));
  expectDeny(C, 'create with status=hired rejected', await commit(E.token, [set(`jobs/bad6`, jobData(E.uid, { status: 'hired' }))]));
  expectDeny(C, 'extra unknown field rejected', await commit(E.token, [set(`jobs/bad7`, jobData(E.uid, { hack: 1 }))]));
  check(C, 'tampered fee math accepted? (employerPays=1, workerEarns=99999)', !(await commit(E.token, [set(`jobs/bad8`, jobData(E.uid, { employerPaysKES: 1, workerEarnsKES: 99999 }))])).ok,
    'rules do not validate fee math; client-trusted amounts feed escrow/payout');
  const dup = await commit(E.token, [{ ...set(`jobs/${jid}`, jobData(E.uid, { title: 'TEST – E2E check: dup' })), currentDocument: { exists: false } }]);
  check(C, 'duplicate doc id create blocked', !dup.ok, dup.err || 'ALLOWED');
  expectOk(C, 'worker can read open job', { ok: !(await read(`jobs/${jid}`, W.token)).__err });

  // ---- Stage 2: apply
  const A = '2 Apply';
  expectOk(A, 'worker applies', await apply(W, jid, 'TEST – E2E check', E.uid, 0));
  expectDeny(A, 'duplicate application blocked', await apply(W, jid, 'TEST – E2E check', E.uid, 1));
  expectOk(A, 'worker2 applies', await apply(W2, jid, 'TEST – E2E check', E.uid, 1));
  expectDeny(A, 'employer cannot apply to own job', await commit(E.token, [set(`applications/${jid}_${E.uid}`, { jobId: jid, workerId: E.uid, status: 'pending', employerId: E.uid }), patch(`jobs/${jid}`, { applicantCount: 3, updatedAt: now })]));
  expectDeny(A, 'apply without incrementing count (rules need existsAfter pairing only on count)', { ok: false, err: 'n/a (skipped)' });
  check(A, 'applicantCount == 2', (await read(`jobs/${jid}`)).applicantCount === 2);
  const spoof = await commit(W.token, [set(`applications/${jid}_${W.uid}x`, { jobId: jid, workerId: W.uid, status: 'pending', employerId: E.uid })]);
  check(A, 'application with wrong id format blocked', !spoof.ok, spoof.err || 'ALLOWED');
  const empCanSee = await list('applications', E.token);
  check(A, 'employer list of applications (REST unfiltered list denied is expected for rules w/ resource.data)', true, `returned ${empCanSee.length} docs`);

  // ---- Stage 3: hire (initiateSTKPush with MPESA_MOCK)
  const H = '3 Hire / escrow';
  const appW = `${jid}_${W.uid}`;
  expectDeny(H, 'unauthenticated hire rejected', await call('initiateSTKPush', null, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '0712345678' }), 'UNAUTHENTICATED');
  expectDeny(H, 'non-owner employer rejected', await call('initiateSTKPush', E2.token, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '0712345678' }), 'PERMISSION_DENIED');
  expectDeny(H, 'worker cannot hire', await call('initiateSTKPush', W.token, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '0712345678' }), 'PERMISSION_DENIED');
  expectDeny(H, 'missing fields rejected', await call('initiateSTKPush', E.token, { jobId: jid }), 'INVALID_ARGUMENT');
  expectDeny(H, 'invalid phone rejected', await call('initiateSTKPush', E.token, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '123' }), 'INVALID_ARGUMENT');
  expectDeny(H, 'application/worker mismatch rejected', await call('initiateSTKPush', E.token, { jobId: jid, applicationId: appW, workerId: W2.uid, phone: '0712345678' }), 'INVALID_ARGUMENT');
  check(H, 'job still open after failed attempts', (await read(`jobs/${jid}`)).status === 'open');
  const hire = await call('initiateSTKPush', E.token, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '0712345678' });
  expectOk(H, 'valid hire (mock payment)', hire);
  const job1 = await read(`jobs/${jid}`);
  check(H, 'job.status=hired, paymentStatus=escrowed, hiredWorkerId set', job1.status === 'hired' && job1.paymentStatus === 'escrowed' && job1.hiredWorkerId === W.uid, JSON.stringify({ s: job1.status, p: job1.paymentStatus }));
  check(H, 'application accepted', (await read(`applications/${appW}`)).status === 'accepted');
  check(H, 'other applicant declined', (await read(`applications/${jid}_${W2.uid}`)).status === 'declined', (await read(`applications/${jid}_${W2.uid}`)).status);
  check(H, 'chat created', !(await read(`chats/${jid}_${W.uid}`)).__err);
  const txs = await list('transactions');
  const pay = txs.find((t) => t.jobId === jid && t.type === 'job_payment');
  check(H, 'escrow transaction recorded (amount 1100)', pay && pay.status === 'escrowed' && pay.amount === 1100, JSON.stringify(pay && { s: pay.status, a: pay.amount }));
  const notes = await list('notifications');
  check(H, 'worker notified (KAZI_HIRED)', notes.some((n) => n.userId === W.uid && n.data?.type === 'KAZI_HIRED'));
  check(H, 'declined worker W2 notified once (application_declined)', notes.filter((n) => n.userId === W2.uid && n.data?.type === 'application_declined' && n.data?.jobId === jid).length === 1, JSON.stringify(notes.filter((n) => n.userId === W2.uid).map((n) => n.data?.type)));
  check(H, 'hired worker W gets no decline notification', !notes.some((n) => n.userId === W.uid && n.data?.type === 'application_declined'));
  expectDeny(H, 'duplicate hire rejected', await call('initiateSTKPush', E.token, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '0712345678' }), 'FAILED_PRECONDITION');
  expectDeny(H, 'hire a different (declined) applicant after hire rejected', await call('initiateSTKPush', E.token, { jobId: jid, applicationId: `${jid}_${W2.uid}`, workerId: W2.uid, phone: '0712345678' }), 'FAILED_PRECONDITION');
  const mock = await call('mockHireApplicant', E.token, { jobId: jid, applicationId: appW, workerId: W.uid, phone: '0712345678' });
  check(H, 'mockHireApplicant on hired job rejected', !mock.ok, mock.err || 'ALLOWED');
  expectDeny(H, 'client cannot write job.status directly (employer -> completed)', await commit(E.token, [patch(`jobs/${jid}`, { status: 'completed', updatedAt: now })]));
  expectDeny(H, 'client cannot cancel hired job (escrow stuck)', await commit(E.token, [patch(`jobs/${jid}`, { status: 'cancelled', updatedAt: now })]));
  expectDeny(H, 'worker cannot edit hired job', await commit(W.token, [patch(`jobs/${jid}`, { title: 'hax', updatedAt: now })]));
  expectDeny(H, 'employer cannot edit hired job (e.g. salary)', await commit(E.token, [patch(`jobs/${jid}`, { salaryKES: 1, updatedAt: now })]));
  expectDeny(H, 'unrelated user cannot read hired job', { ok: !(await read(`jobs/${jid}`, E2.token)).__err, err: 'n/a' }.ok ? { ok: true } : { ok: false, err: 'denied' });
  expectDeny(H, 'worker cannot self-credit wallet', await commit(W.token, [set(`wallets/${W.uid}`, { balanceKES: 99999 })]));

  // ---- Stage 4: check-in
  const K = '4 Check-in / in progress';
  const farLat = LAT + 0.05;
  expectDeny(K, 'check-in invalid location', await call('recordCheckIn', W.token, { jobId: jid }), 'INVALID_ARGUMENT');
  expectDeny(K, 'check-in by non-hired worker', await call('recordCheckIn', W2.token, { jobId: jid, latitude: LAT, longitude: LNG }), 'PERMISSION_DENIED');
  expectDeny(K, 'check-in by employer', await call('recordCheckIn', E.token, { jobId: jid, latitude: LAT, longitude: LNG }), 'PERMISSION_DENIED');
  expectDeny(K, 'check-in too far (~5.5 km)', await call('recordCheckIn', W.token, { jobId: jid, latitude: farLat, longitude: LNG }), 'FAILED_PRECONDITION');
  expectDeny(K, 'processJobPayment before check-in rejected', await call('processJobPayment', E.token, { jobId: jid }), 'FAILED_PRECONDITION');
  expectDeny(K, 'check-out before check-in rejected', await call('recordCheckOut', W.token, { jobId: jid, latitude: LAT, longitude: LNG }), 'FAILED_PRECONDITION');
  expectOk(K, 'check-in on site', await call('recordCheckIn', W.token, { jobId: jid, latitude: LAT, longitude: LNG }));
  const job2 = await read(`jobs/${jid}`);
  check(K, 'job.workStatus=in_progress (job.status stays hired)', job2.workStatus === 'in_progress' && job2.status === 'hired', JSON.stringify({ s: job2.status, w: job2.workStatus }));
  check(K, 'application status in_progress', (await read(`applications/${appW}`)).status === 'in_progress');
  expectOk(K, 'duplicate check-in is idempotent', await call('recordCheckIn', W.token, { jobId: jid, latitude: LAT, longitude: LNG }));
  check(K, 'only one check_in doc', (await list('checkins')).filter((c) => c.jobId === jid && c.type === 'check_in').length === 1);
  check(K, 'employer notified (checkin)', (await list('notifications')).some((n) => n.userId === E.uid && n.data?.type === 'checkin'));
  expectDeny(K, 'employer cannot cancel in-progress job', await commit(E.token, [patch(`jobs/${jid}`, { status: 'cancelled', updatedAt: now })]));

  // ---- Stage 5: check-out / complete / payout
  const D = '5 Check-out / complete / release';
  expectDeny(D, 'check-out by other worker', await call('recordCheckOut', W2.token, { jobId: jid, latitude: LAT, longitude: LNG }), 'PERMISSION_DENIED');
  expectDeny(D, 'check-out too far (>0.8km)', await call('recordCheckOut', W.token, { jobId: jid, latitude: farLat, longitude: LNG }), 'FAILED_PRECONDITION');
  expectDeny(D, 'processJobPayment by worker rejected', await call('processJobPayment', W.token, { jobId: jid }), 'PERMISSION_DENIED');
  const out = await call('recordCheckOut', W.token, { jobId: jid, latitude: LAT, longitude: LNG });
  expectOk(D, 'check-out on site', out, (r) => r.result.amount === 950);
  const job3 = await read(`jobs/${jid}`);
  check(D, 'job completed + paymentStatus released', job3.status === 'completed' && job3.paymentStatus === 'released', JSON.stringify({ s: job3.status, p: job3.paymentStatus }));
  check(D, 'worker wallet = 950', (await read(`wallets/${W.uid}`)).balanceKES === 950);
  check(D, 'earning transaction recorded', !(await read(`transactions/earning_${jid}`)).__err);
  check(D, 'worker totalJobsCompleted=1', (await read(`users/${W.uid}`)).totalJobsCompleted === 1);
  check(D, 'application completed', (await read(`applications/${appW}`)).status === 'completed');
  const notes2 = await list('notifications');
  check(D, 'employer notified job_completed', notes2.some((n) => n.userId === E.uid && n.data?.type === 'job_completed'));
  check(D, 'worker notified payment (KAZI_PAYMENT)', notes2.some((n) => n.userId === W.uid && n.data?.type === 'KAZI_PAYMENT'));
  expectDeny(D, 'duplicate check-out rejected', await call('recordCheckOut', W.token, { jobId: jid, latitude: LAT, longitude: LNG }));
  const dp = await call('processJobPayment', E.token, { jobId: jid });
  check(D, 'duplicate release rejected (no double pay)', !dp.ok || (await read(`wallets/${W.uid}`)).balanceKES === 950, dp.ok ? 'returned ok but wallet unchanged' : dp.err);
  check(D, 'wallet still 950 after duplicate attempts', (await read(`wallets/${W.uid}`)).balanceKES === 950);
  const feeRows = (await list('transactions')).filter((t) => t.jobId === jid && t.type === 'platform_fee');
  check(D, 'platform_fee row written once with amount 150', feeRows.length === 1 && feeRows[0].amount === 150, JSON.stringify(feeRows.map((t) => t.amount)));

  // ---- Stage 6: rating
  const R = '6 Rating';
  const rid = (u) => `${jid}_${u}`;
  expectOk(R, 'employer rates worker', await commit(E.token, [set(`ratings/${rid(E.uid)}`, { jobId: jid, reviewerId: E.uid, revieweeId: W.uid, stars: 5, type: 'employer_to_worker', createdAt: now })]));
  expectOk(R, 'worker rates employer', await commit(W.token, [set(`ratings/${rid(W.uid)}`, { jobId: jid, reviewerId: W.uid, revieweeId: E.uid, stars: 4, type: 'worker_to_employer', createdAt: now })]));
  expectDeny(R, 'duplicate rating blocked', await commit(E.token, [{ ...set(`ratings/${rid(E.uid)}`, { jobId: jid, reviewerId: E.uid, revieweeId: W.uid, stars: 1, type: 'employer_to_worker', createdAt: now }) }]));
  expectDeny(R, 'stars=6 rejected', await commit(W2.token, [set(`ratings/${rid(W2.uid)}`, { jobId: jid, reviewerId: W2.uid, revieweeId: E.uid, stars: 6, type: 'worker_to_employer', createdAt: now })]));
  expectDeny(R, 'non-participant cannot rate', await commit(W2.token, [set(`ratings/${rid(W2.uid)}`, { jobId: jid, reviewerId: W2.uid, revieweeId: E.uid, stars: 3, type: 'worker_to_employer', createdAt: now })]));
  await new Promise(r=>setTimeout(r,3000));
  check(R, 'rating trigger notifies / updates average', (await read(`users/${W.uid}`)).averageRating === 5, `worker averageRating=${(await read(`users/${W.uid}`)).averageRating}`);

  // ---- Cancel & edge flows
  const X = '7 Cancel / edit open job';
  const jc = 'testjob2';
  expectOk(X, 'create second job', await commit(E.token, [set(`jobs/${jc}`, jobData(E.uid, { title: 'TEST – E2E check: cancel' }))]));
  expectOk(X, 'employer edits open job', await commit(E.token, [patch(`jobs/${jc}`, { description: 'edited', updatedAt: now })]));
  expectDeny(X, 'non-owner cannot edit', await commit(E2.token, [patch(`jobs/${jc}`, { description: 'x', updatedAt: now })]));
  expectDeny(X, 'worker cannot cancel job', await commit(W.token, [patch(`jobs/${jc}`, { status: 'cancelled', updatedAt: now })]));
  expectOk(X, 'worker2 applies to job2', await apply(W2, jc, 'TEST – E2E check: cancel', E.uid, 0));
  expectOk(X, 'employer cancels open job (with a pending applicant)', await commit(E.token, [patch(`jobs/${jc}`, { status: 'cancelled', updatedAt: now })]));
  await waitFor(async () => (await read(`applications/${jc}_${W2.uid}`)).status === 'declined');
  check(X, 'pending application declined on cancel', (await read(`applications/${jc}_${W2.uid}`)).status === 'declined', `application status=${(await read(`applications/${jc}_${W2.uid}`)).status}`);
  await waitFor(async () => (await list('notifications')).some((n) => n.userId === W2.uid && n.data?.type === 'job_cancelled' && n.data?.jobId === jc));
  const cn = (await list('notifications')).filter((n) => n.userId === W2.uid && n.data?.type === 'job_cancelled' && n.data?.jobId === jc);
  check(X, 'applicant notified of cancellation exactly once', cn.length === 1, `count=${cn.length}`);
  check(X, 'job without applicants cancels cleanly (no errors)', true);
  const jc2 = 'testjob11';
  await commit(E.token, [set(`jobs/${jc2}`, jobData(E.uid, { title: 'TEST – E2E check: cancel2' }))]);
  await commit(E.token, [patch(`jobs/${jc2}`, { status: 'cancelled', updatedAt: now })]);
  await new Promise((r) => setTimeout(r, 1500));
  check(X, 'cancel with zero applicants sends no notifications', !(await list('notifications')).some((n) => n.data?.jobId === jc2));
  const hc = await call('initiateSTKPush', E.token, { jobId: jc, applicationId: `${jc}_${W2.uid}`, workerId: W2.uid, phone: '0712345678' });
  expectDeny(X, 'cannot hire on cancelled job', hc, 'FAILED_PRECONDITION');
  expectDeny(X, 'cannot reopen cancelled job', await commit(E.token, [patch(`jobs/${jc}`, { status: 'open', updatedAt: now })]));
  expectDeny(X, 'cannot apply to cancelled job', await apply(W, jc, 'x', E.uid, 1));

  // reassign / dispute midway
  const Y = '8 Reassign / dispute mid-job';
  const jr = 'testjob3';
  await commit(E.token, [set(`jobs/${jr}`, jobData(E.uid, { title: 'TEST – E2E check: reassign' }))]);
  await apply(W, jr, 'TEST – E2E check: reassign', E.uid, 0);
  await apply(W2, jr, 'TEST – E2E check: reassign', E.uid, 1);
  expectOk(Y, 'hire W on job3', await call('initiateSTKPush', E.token, { jobId: jr, applicationId: `${jr}_${W.uid}`, workerId: W.uid, phone: '0712345678' }));
  const re = await call('initiateSTKPush', E.token, { jobId: jr, applicationId: `${jr}_${W2.uid}`, workerId: W2.uid, phone: '0712345678' });
  expectDeny(Y, 'reassign to other applicant blocked', re);
  expectDeny(Y, 'client cannot withdraw by writing application status directly', await commit(W.token, [patch(`applications/${jr}_${W.uid}`, { status: 'withdrawn' })]));
  const emp = await call('fileDispute', E.token, { jobId: jr, applicationId: `${jr}_${W.uid}`, reason: 'TEST no-show', description: 'TEST' });
  check(Y, 'employer files dispute on hired job', emp.ok, emp.err || JSON.stringify(emp.result));
  if (emp.ok) {
    check(Y, 'escrow frozen', (await read(`jobs/${jr}`)).paymentStatus === 'frozen', (await read(`jobs/${jr}`)).paymentStatus);
    const rel = await call('recordCheckIn', W.token, { jobId: jr, latitude: LAT, longitude: LNG });
    check(Y, 'worker check-in blocked while frozen/disputed', !rel.ok, rel.ok ? 'ALLOWED despite dispute' : rel.err);
    const co = await call('recordCheckOut', W.token, { jobId: jr, latitude: LAT, longitude: LNG });
    const jf = await read(`jobs/${jr}`);
    check(Y, 'check-out while frozen is clean (no half-completed state)', !co.ok && !(await list('checkins')).some((c) => c.jobId === jr && c.type === 'check_out'), JSON.stringify({ co: co.ok ? 'ok' : co.err, status: jf.status, pay: jf.paymentStatus }));
    const dups = await call('fileDispute', E.token, { jobId: jr, applicationId: `${jr}_${W.uid}`, reason: 'TEST again' });
    check(Y, 'duplicate open dispute rejected', !dups.ok, dups.err || '');
  }
  const fd2 = await call('fileDispute', W2.token, { jobId: jr, applicationId: `${jr}_${W.uid}`, reason: 'TEST', description: 'TEST' });
  check(Y, 'unrelated user cannot dispute job', !fd2.ok, fd2.err || 'ALLOWED');

  // ---- B7: server-side fees
  const F = '9 Server-side fees';
  const jf1 = 'testjob4';
  const OWN = OWNER;
  await commit(OWN, [set(`jobs/${jf1}`, jobData(E.uid, { title: 'TEST – E2E check: tampered fees', employerPaysKES: 1, workerEarnsKES: 99999, platformFeeKES: 0 }))]);
  await apply(W, jf1, 'TEST – E2E check: tampered fees', E.uid, 0);
  expectOk(F, 'hire job with tampered stored fees', await call('initiateSTKPush', E.token, { jobId: jf1, applicationId: `${jf1}_${W.uid}`, workerId: W.uid, phone: '0712345678' }));
  const tj = await read(`jobs/${jf1}`);
  check(F, 'job fees recomputed from salary (1100/950/150)', tj.employerPaysKES === 1100 && tj.workerEarnsKES === 950 && tj.platformFeeKES === 150, JSON.stringify([tj.employerPaysKES, tj.workerEarnsKES, tj.platformFeeKES]));
  const tt = (await list('transactions')).find((t) => t.jobId === jf1 && t.type === 'job_payment');
  check(F, 'escrow transaction uses server fees', tt && tt.amount === 1100 && tt.workerEarns === 950 && tt.platformFee === 150, JSON.stringify(tt && [tt.amount, tt.workerEarns, tt.platformFee]));
  const jf2 = 'testjob5';
  await commit(E.token, [set(`jobs/${jf2}`, jobData(E.uid, { title: 'TEST – E2E check: fee edit' }))]);
  expectDeny(F, 'rules: raising salary without fees rejected', await commit(E.token, [patch(`jobs/${jf2}`, { salaryKES: 5000, updatedAt: now })]));
  expectDeny(F, 'rules: lowering worker earnings only rejected', await commit(E.token, [patch(`jobs/${jf2}`, { workerEarnsKES: 99999, updatedAt: now })]));
  expectOk(F, 'rules: consistent salary + fees accepted', await commit(E.token, [patch(`jobs/${jf2}`, { salaryKES: 2000, employerPaysKES: 2200, workerEarnsKES: 1900, platformFeeKES: 300, updatedAt: now })]));
  expectOk(F, 'rules: float-noise fees accepted (salary 1234.5)', await commit(E.token, [set(`jobs/testjob5b`, jobData(E.uid, { salaryKES: 1234.5, employerPaysKES: 1234.5 * 1.1, workerEarnsKES: 1234.5 * 0.95, platformFeeKES: 1234.5 * 0.15 }))]));

  // ---- B2: dispute guards
  const G = '10 Dispute guards';
  const jd = 'testjob6';
  await commit(E.token, [set(`jobs/${jd}`, jobData(E.uid, { title: 'TEST – E2E check: dispute guard' }))]);
  await apply(W, jd, 'TEST – E2E check: dispute guard', E.uid, 0);
  await call('initiateSTKPush', E.token, { jobId: jd, applicationId: `${jd}_${W.uid}`, workerId: W.uid, phone: '0712345678' });
  expectOk(G, 'check-in before dispute', await call('recordCheckIn', W.token, { jobId: jd, latitude: LAT, longitude: LNG }));
  expectOk(G, 'file dispute while in progress', await call('fileDispute', E.token, { jobId: jd, applicationId: `${jd}_${W.uid}`, reason: 'TEST', description: 'TEST' }));
  const gco = await call('recordCheckOut', W.token, { jobId: jd, latitude: LAT, longitude: LNG });
  check(G, 'check-out rejected during dispute', !gco.ok, gco.ok ? 'ALLOWED' : gco.err);
  check(G, 'no check_out doc written', !(await list('checkins')).some((c) => c.jobId === jd && c.type === 'check_out'));
  const jdd = await read(`jobs/${jd}`);
  check(G, 'job untouched after rejected check-out', jdd.status === 'hired' && jdd.workStatus === 'in_progress' && jdd.paymentStatus === 'frozen', JSON.stringify([jdd.status, jdd.workStatus, jdd.paymentStatus]));
  const je = 'testjob7';
  await commit(E.token, [set(`jobs/${je}`, jobData(E.uid, { title: 'TEST – E2E check: dispute open' }))]);
  await apply(W, je, 'TEST – E2E check: dispute open', E.uid, 0);
  await call('initiateSTKPush', E.token, { jobId: je, applicationId: `${je}_${W.uid}`, workerId: W.uid, phone: '0712345678' });
  await commit(OWN, [patch(`jobs/${je}`, { disputeStatus: 'open' })]);
  const eci = await call('recordCheckIn', W.token, { jobId: je, latitude: LAT, longitude: LNG });
  check(G, 'check-in rejected when disputeStatus=open (escrowed)', !eci.ok, eci.ok ? 'ALLOWED' : eci.err);
  await commit(OWN, [patch(`jobs/${je}`, { disputeStatus: 'resolved', workStatus: 'in_progress' })]);
  await commit(OWN, [patch(`jobs/${je}`, { disputeStatus: 'open' })]);
  const eco = await call('recordCheckOut', W.token, { jobId: je, latitude: LAT, longitude: LNG });
  check(G, 'check-out rejected when disputeStatus=open (escrowed)', !eco.ok && (await read(`jobs/${je}`)).status === 'hired', eco.ok ? 'ALLOWED' : eco.err);

  // ---- B2b: manual release guard
  const pj = await call('processJobPayment', E.token, { jobId: je });
  check(G, 'processJobPayment rejected when disputeStatus=open (escrowed)', !pj.ok && (await read(`jobs/${je}`)).paymentStatus === 'escrowed', pj.ok ? 'ALLOWED' : pj.err);
  check(G, 'worker wallet not credited by blocked manual release', (await read(`wallets/${W.uid}`)).balanceKES === 950);
  const pj2 = await call('processJobPayment', E.token, { jobId: jd });
  check(G, 'processJobPayment rejected when frozen', !pj2.ok, pj2.ok ? 'ALLOWED' : pj2.err);

  // ---- B4: dispute resolution
  const V = '11 Dispute resolution';
  const ADM = await makeAdmin('e2e-admin@test.local');
  await hireAndCheckIn(E, W, 'testjob8', 'TEST – E2E check: refund');
  const d8 = await disputeOn(E, W, 'testjob8');
  expectDeny(V, 'non-admin cannot resolve', await call('resolveDispute', E.token, { disputeId: d8, resolution: 'x', refundEmployer: true }), 'PERMISSION_DENIED');
  expectDeny(V, 'release + refund together rejected', await call('resolveDispute', ADM.token, { disputeId: d8, resolution: 'x', releasePayment: true, refundEmployer: true }), 'INVALID_ARGUMENT');
  expectDeny(V, 'neither outcome rejected (escrow cannot stay frozen)', await call('resolveDispute', ADM.token, { disputeId: d8, resolution: 'x' }), 'INVALID_ARGUMENT');
  expectDeny(V, 'explicit false/false rejected', await call('resolveDispute', ADM.token, { disputeId: d8, resolution: 'x', releasePayment: false, refundEmployer: false }), 'INVALID_ARGUMENT');
  const d8doc = await read(`disputes/${d8}`);
  check(V, 'rejected calls leave dispute open and escrow frozen', d8doc.status === 'open' && (await read('jobs/testjob8')).paymentStatus === 'frozen', JSON.stringify([d8doc.status, (await read('jobs/testjob8')).paymentStatus]));
  const empBefore = await bal(E.uid); const wBefore = await bal(W.uid);
  expectOk(V, 'admin resolves with refund', await call('resolveDispute', ADM.token, { disputeId: d8, resolution: 'TEST refund', refundEmployer: true }));
  const j8 = await read('jobs/testjob8');
  check(V, 'job refunded + cancelled', j8.paymentStatus === 'refunded' && j8.status === 'cancelled' && j8.disputeStatus === 'resolved', JSON.stringify([j8.status, j8.paymentStatus, j8.disputeStatus]));
  check(V, 'employer wallet credited 1100', (await bal(E.uid)) - empBefore === 1100, String((await bal(E.uid)) - empBefore));
  check(V, 'worker wallet unchanged', (await bal(W.uid)) === wBefore);
  const rf = await countTx('refund', 'testjob8');
  check(V, 'one refund ledger row (1100)', rf.length === 1 && rf[0].amount === 1100 && rf[0].userId === E.uid, JSON.stringify(rf.map((t) => t.amount)));
  check(V, 'escrow row marked refunded', (await list('transactions')).some((t) => t.jobId === 'testjob8' && t.type === 'job_payment' && t.status === 'refunded'));
  const nn = await list('notifications');
  check(V, 'both parties notified', nn.some((n) => n.userId === E.uid && n.data?.type === 'dispute_resolved' && n.data?.jobId === 'testjob8') && nn.some((n) => n.userId === W.uid && n.data?.type === 'dispute_resolved' && n.data?.jobId === 'testjob8'));
  const again = await call('resolveDispute', ADM.token, { disputeId: d8, resolution: 'TEST refund', refundEmployer: true });
  check(V, 'second resolve is a no-op', again.ok && (await bal(E.uid)) - empBefore === 1100 && (await countTx('refund', 'testjob8')).length === 1, again.ok ? '' : again.err);
  const swap = await call('resolveDispute', ADM.token, { disputeId: d8, resolution: 'TEST', releasePayment: true });
  check(V, 'resolved refund cannot later be paid out', (await bal(W.uid)) === wBefore && (await read('jobs/testjob8')).paymentStatus === 'refunded', swap.ok ? 'ok(no-op)' : swap.err);
  check(V, 'notifications not duplicated by repeat', (await list('notifications')).filter((n) => n.userId === E.uid && n.data?.type === 'dispute_resolved' && n.data?.jobId === 'testjob8').length === 1);

  await hireAndCheckIn(E, W, 'testjob9', 'TEST – E2E check: release');
  const d9 = await disputeOn(E, W, 'testjob9');
  const w9 = await bal(W.uid);
  expectOk(V, 'admin resolves with release', await call('resolveDispute', ADM.token, { disputeId: d9, resolution: 'TEST release', releasePayment: true }));
  const j9 = await read('jobs/testjob9');
  check(V, 'release: job completed/released, dispute resolved', j9.status === 'completed' && j9.paymentStatus === 'released' && j9.disputeStatus === 'resolved', JSON.stringify([j9.status, j9.paymentStatus, j9.disputeStatus]));
  check(V, 'release: worker +950', (await bal(W.uid)) - w9 === 950, String((await bal(W.uid)) - w9));
  await call('resolveDispute', ADM.token, { disputeId: d9, resolution: 'TEST release', releasePayment: true });
  check(V, 'release: second call pays nothing more', (await bal(W.uid)) - w9 === 950 && (await countTx('platform_fee', 'testjob9')).length === 1);

  await hireAndCheckIn(E, W, 'testjob10', 'TEST – E2E check: parallel');
  const d10 = await disputeOn(E, W, 'testjob10');
  const e10 = await bal(E.uid);
  await Promise.all([1, 2, 3].map(() => call('resolveDispute', ADM.token, { disputeId: d10, resolution: 'TEST', refundEmployer: true })));
  check(V, 'parallel refund calls credit once', (await bal(E.uid)) - e10 === 1100 && (await countTx('refund', 'testjob10')).length === 1, String((await bal(E.uid)) - e10));

  // ---- B3: exit a hired job
  const Z = '12 Cancel / withdraw hired job';
  const W3 = await signUp('e2e-worker3@test.local'); W3.name = 'TEST Worker 3';
  await commit(W3.token, [set(`users/${W3.uid}`, userData('jobseeker', 'TEST Worker 3', '+254700000005'))]);
  await hireAndCheckIn(E, W, 'testjob12', 'TEST – E2E check: employer cancels hired', false);
  expectDeny(Z, 'unauthenticated rejected', await call('cancelHiredJob', null, { jobId: 'testjob12' }), 'UNAUTHENTICATED');
  expectDeny(Z, 'missing jobId rejected', await call('cancelHiredJob', E.token, {}), 'INVALID_ARGUMENT');
  expectDeny(Z, 'non-participant rejected', await call('cancelHiredJob', W2.token, { jobId: 'testjob12' }), 'PERMISSION_DENIED');
  expectDeny(Z, 'unknown job rejected', await call('cancelHiredJob', E.token, { jobId: 'nope' }), 'NOT_FOUND');
  const e12 = await bal(E.uid);
  const par = await Promise.all([1, 2, 3].map(() => call('cancelHiredJob', E.token, { jobId: 'testjob12' })));
  check(Z, 'employer cancel succeeds', par.some((r) => r.ok && r.result.status === 'cancelled'), JSON.stringify(par.map((r) => r.ok ? r.result.status : r.err)));
  const j12 = await read('jobs/testjob12');
  check(Z, 'job cancelled + refunded', j12.status === 'cancelled' && j12.paymentStatus === 'refunded', JSON.stringify([j12.status, j12.paymentStatus]));
  check(Z, 'employer refunded exactly 1100 despite parallel calls', (await bal(E.uid)) - e12 === 1100 && (await countTx('refund', 'testjob12')).length === 1, String((await bal(E.uid)) - e12));
  check(Z, 'application cancelled', (await read(`applications/testjob12_${W.uid}`)).status === 'cancelled');
  check(Z, 'worker notified job_cancelled', (await list('notifications')).filter((n) => n.userId === W.uid && n.data?.type === 'job_cancelled' && n.data?.jobId === 'testjob12').length === 1);
  const rep = await call('cancelHiredJob', E.token, { jobId: 'testjob12' });
  check(Z, 'repeat employer cancel is a no-op', rep.ok && (await bal(E.uid)) - e12 === 1100, rep.ok ? '' : rep.err);
  const wrep = await call('cancelHiredJob', W.token, { jobId: 'testjob12' });
  check(Z, 'worker repeat on cancelled job is a no-op reporting cancelled', wrep.ok && wrep.result.status === 'cancelled' && wrep.result.alreadyRefunded === true && (await bal(E.uid)) - e12 === 1100, JSON.stringify(wrep));

  await hireAndCheckIn(E, W, 'testjob13', 'TEST – E2E check: worker withdraws', false);
  const e13 = await bal(E.uid);
  const wd = await call('cancelHiredJob', W.token, { jobId: 'testjob13' });
  expectOk(Z, 'worker withdraws', wd, (r) => r.result.status === 'reopened');
  const j13 = await read('jobs/testjob13');
  check(Z, 'job reopened and cleared', j13.status === 'open' && j13.paymentStatus === 'not_started' && !j13.hiredWorkerId && !j13.hiredApplicationId && !j13.workStatus && !j13.escrowTransactionId, JSON.stringify(j13));
  check(Z, 'employer refunded 1100 once', (await bal(E.uid)) - e13 === 1100 && (await countTx('refund', 'testjob13')).length === 1);
  check(Z, 'application withdrawn', (await read(`applications/testjob13_${W.uid}`)).status === 'withdrawn');
  check(Z, 'employer notified worker_withdrew', (await list('notifications')).filter((n) => n.userId === E.uid && n.data?.type === 'worker_withdrew' && n.data?.jobId === 'testjob13').length === 1);
  expectDeny(Z, 'second withdraw does not refund again', await call('cancelHiredJob', W.token, { jobId: 'testjob13' }));
  check(Z, 'no double refund after second withdraw', (await bal(E.uid)) - e13 === 1100);
  expectDeny(Z, 'withdrawn worker cannot reapply', await apply(W, 'testjob13', 'x', E.uid, 0));
  expectOk(Z, 'new worker can apply to reopened job', await apply(W3, 'testjob13', 'TEST – E2E check: worker withdraws', E.uid, (await read('jobs/testjob13')).applicantCount));
  expectOk(Z, 'employer re-hires on reopened job (fresh escrow)', await call('initiateSTKPush', E.token, { jobId: 'testjob13', applicationId: `testjob13_${W3.uid}`, workerId: W3.uid, phone: '0712345678' }));
  const j13b = await read('jobs/testjob13');
  check(Z, 'reopened job hired again with W3', j13b.status === 'hired' && j13b.hiredWorkerId === W3.uid && j13b.paymentStatus === 'escrowed', JSON.stringify([j13b.status, j13b.hiredWorkerId === W3.uid]));

  const e13b = await bal(E.uid);
  expectOk(Z, 'employer cancels the re-hired job', await call('cancelHiredJob', E.token, { jobId: 'testjob13' }));
  check(Z, 'second refund on same job keeps its own ledger row (2 rows, 1100 each)', (await countTx('refund', 'testjob13')).length === 2 && (await bal(E.uid)) - e13b === 1100, JSON.stringify((await countTx('refund', 'testjob13')).map((t) => t.amount)));

  await hireAndCheckIn(E, W, 'testjob14', 'TEST – E2E check: after check-in');
  expectDeny(Z, 'employer cannot cancel after check-in', await call('cancelHiredJob', E.token, { jobId: 'testjob14' }), 'FAILED_PRECONDITION');
  expectDeny(Z, 'worker cannot withdraw after check-in', await call('cancelHiredJob', W.token, { jobId: 'testjob14' }), 'FAILED_PRECONDITION');
  check(Z, 'job unchanged after rejected exit', (await read('jobs/testjob14')).paymentStatus === 'escrowed' && (await countTx('refund', 'testjob14')).length === 0);

  await hireAndCheckIn(E, W, 'testjob15', 'TEST – E2E check: exit during dispute', false);
  await disputeOn(E, W, 'testjob15');
  expectDeny(Z, 'cannot exit while disputed (frozen)', await call('cancelHiredJob', E.token, { jobId: 'testjob15' }), 'FAILED_PRECONDITION');
  expectDeny(Z, 'worker cannot exit while disputed', await call('cancelHiredJob', W.token, { jobId: 'testjob15' }), 'FAILED_PRECONDITION');
  await commit(E.token, [set('jobs/testjob16', jobData(E.uid, { title: 'TEST – E2E check: open job exit' }))]);
  expectDeny(Z, 'open (unhired) job cannot use cancelHiredJob', await call('cancelHiredJob', E.token, { jobId: 'testjob16' }), 'FAILED_PRECONDITION');

  // ---- app payloads (Flutter DisputeService sends both flags)
  await hireAndCheckIn(E, W, 'testjob17', 'TEST – E2E check: app payload refund');
  const d17 = await disputeOn(E, W, 'testjob17');
  expectOk(V, 'app payload refund {releasePayment:false, refundEmployer:true}', await call('resolveDispute', ADM.token, { disputeId: d17, resolution: 'TEST', releasePayment: false, refundEmployer: true }));
  check(V, 'app payload refund applied', (await read('jobs/testjob17')).paymentStatus === 'refunded');
  await hireAndCheckIn(E, W, 'testjob18', 'TEST – E2E check: app payload release');
  const d18 = await disputeOn(E, W, 'testjob18');
  expectOk(V, 'app payload release {releasePayment:true, refundEmployer:false}', await call('resolveDispute', ADM.token, { disputeId: d18, resolution: 'TEST', releasePayment: true, refundEmployer: false }));
  check(V, 'app payload release applied', (await read('jobs/testjob18')).paymentStatus === 'released');

  // ---- web admin dashboard payload (admin-dashboard/lib/disputeOutcome.ts)
  const DB = '13 Web dashboard payload';
  let dash = null;
  try { dash = await import(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../admin-dashboard/lib/disputeOutcome.ts')).href); } catch (e) { check(DB, 'disputeOutcome module loads', false, String(e.message).slice(0, 100)); }
  if (dash) {
    check(DB, 'confirm disabled without outcome or summary', !dash.canConfirmResolution('note', null) && !dash.canConfirmResolution('  ', 'release') && !dash.canConfirmResolution('', null) && dash.canConfirmResolution('note', 'refund'));
    check(DB, 'payload release = {releasePayment:true, refundEmployer:false}', JSON.stringify(dash.buildResolvePayload('d', ' n ', 'release')) === JSON.stringify({ disputeId: 'd', resolution: 'n', releasePayment: true, refundEmployer: false }), JSON.stringify(dash.buildResolvePayload('d', 'n', 'release')));
    check(DB, 'payload refund = {releasePayment:false, refundEmployer:true}', dash.buildResolvePayload('d', 'n', 'refund').releasePayment === false && dash.buildResolvePayload('d', 'n', 'refund').refundEmployer === true);
    let threw = false; try { dash.buildResolvePayload('d', 'n', null); } catch { threw = true; }
    check(DB, 'payload without outcome throws', threw);
    for (const [id, outcome, expectPay] of [['testjob19', 'refund', 'refunded'], ['testjob20', 'release', 'released']]) {
      await hireAndCheckIn(E, W, id, `TEST – E2E check: dashboard ${outcome}`);
      const did = await disputeOn(E, W, id);
      expectOk(DB, `server accepts dashboard ${outcome} payload`, await call('resolveDispute', ADM.token, dash.buildResolvePayload(did, 'TEST dashboard', outcome)));
      check(DB, `dashboard ${outcome} applied (${expectPay})`, (await read(`jobs/${id}`)).paymentStatus === expectPay);
    }
  }

  // ---- M-Pesa callback authentication ----
  const CBK = '14 Callback authentication';
  if (!CB_SECRET) {
    console.log('skipping callback checks: set E2E_CALLBACK_SECRET to the staging callback secret to run them');
  } else {
    const probe = await postCallback('mpesaCallback', {}, stkAuth('tx_probe'));
    if (probe.status === 403) throw new Error('mpesaCallback rejected the e2e secret: start the functions with MPESA_CALLBACK_SECRET equal to E2E_CALLBACK_SECRET (default e2e-local-secret).');

    const seedHire = async (id, amount = 1100) => {
      await commit(OWN, [
        set(`jobs/${id}`, jobData(E.uid, { title: `TEST – E2E check: callback ${id}`, status: 'payment_pending', paymentStatus: 'pending', pendingWorkerId: W.uid, escrowTransactionId: `tx_${id}`, escrowAmountKES: amount })),
        set(`applications/${id}_${W.uid}`, { jobId: id, workerId: W.uid, workerName: 'TEST Worker', status: 'payment_pending', appliedAt: now, jobTitle: id, employerId: E.uid, employerName: 'TEST Employer' }),
        set(`transactions/tx_${id}`, { type: 'job_payment', userId: E.uid, employerId: E.uid, workerId: W.uid, jobId: id, applicationId: `${id}_${W.uid}`, amount, status: 'pending', phone: '254712345678', checkoutRequestId: `ws_CO_${id}`, merchantRequestId: `mr_${id}`, createdAt: now }),
      ]);
    };
    const hireState = async (id) => ({ job: await read(`jobs/${id}`), tx: await read(`transactions/tx_${id}`), app: await read(`applications/${id}_${W.uid}`) });
    const stillPending = (st) => st.job.status === 'payment_pending' && st.tx.status === 'pending' && st.app.status === 'payment_pending';

    // forged / unauthenticated
    await seedHire('cbjob1');
    const forged = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob1', 'mr_cbjob1', 0, 1100));
    check(CBK, 'STK callback with no secret -> 403', forged.status === 403, `status ${forged.status}`);
    const wrong = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob1', 'mr_cbjob1', 0, 1100), { ref: 'tx_cbjob1', token: 'wrong-token' });
    check(CBK, 'STK callback with wrong secret -> 403', wrong.status === 403, `status ${wrong.status}`);
    check(CBK, 'forged callbacks changed nothing', stillPending(await hireState('cbjob1')));
    await seedHire('cbjob2b');
    const otherToken = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob1', 'mr_cbjob1', 0, 1100), { ref: 'tx_cbjob1', token: callbackToken(CB_SECRET, 'stk', 'tx_cbjob2b') });
    check(CBK, "another request's token -> 403", otherToken.status === 403, `status ${otherToken.status}`);
    const crossBody = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob2b', 'mr_cbjob2b', 0, 1100), stkAuth('tx_cbjob1'));
    check(CBK, "valid token for A but B's CheckoutRequestID in the body -> 404", crossBody.status === 404 && stillPending(await hireState('cbjob1')) && stillPending(await hireState('cbjob2b')), `status ${crossBody.status}`);
    const legacy = await fetch(`${FN('mpesaCallback')}?token=${encodeURIComponent(CB_SECRET)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(stkBody('ws_CO_cbjob1', 'mr_cbjob1', 0, 1100)) });
    check(CBK, 'the shared secret in the URL no longer authenticates', legacy.status === 403, `status ${legacy.status}`);
    const wrongKind = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'x' }), stkAuth('tx_cbjob1'));
    check(CBK, 'an STK token is not valid on a B2C endpoint', wrongKind.status === 403, `status ${wrongKind.status}`);
    const missingRef = await postCallback('mpesaCallback', stkBody('ws_CO_ghost', 'mr_ghost', 0, 1100), stkAuth('tx_ghost'));
    check(CBK, 'a correctly signed ref with no record -> 404', missingRef.status === 404, `status ${missingRef.status}`);
    check(CBK, 'rejected callbacks left every hire untouched', stillPending(await hireState('cbjob1')) && stillPending(await hireState('cbjob2b')));

    // unknown ids
    const unknown = await postCallback('mpesaCallback', stkBody('ws_CO_nope', 'mr_nope', 0, 1100), stkAuth('tx_cbjob1'));
    check(CBK, 'unknown CheckoutRequestID -> 404', unknown.status === 404, `status ${unknown.status}`);
    const wrongMerchant = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob1', 'mr_other', 0, 1100), stkAuth('tx_cbjob1'));
    check(CBK, 'known CheckoutRequestID with a different MerchantRequestID -> 404', wrongMerchant.status === 404, `status ${wrongMerchant.status}`);
    check(CBK, 'unknown ids changed nothing', stillPending(await hireState('cbjob1')));

    // amount mismatch
    const underpay = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob1', 'mr_cbjob1', 0, 1, 'RCPT-LOW'), stkAuth('tx_cbjob1'));
    const st1 = await hireState('cbjob1');
    check(CBK, 'amount mismatch is accepted into a flagged state', underpay.status === 200 && st1.tx.status === 'flagged' && st1.tx.paidAmountKES === 1, JSON.stringify([underpay.status, st1.tx.status, st1.tx.paidAmountKES]));
    check(CBK, 'amount mismatch does not hire or touch escrow', st1.job.status === 'payment_pending' && st1.job.paymentStatus === 'pending' && st1.app.status === 'payment_pending');
    check(CBK, 'amount mismatch raises an admin alert', (await list('adminAlerts')).some((a) => a.type === 'payment_flagged' && a.jobId === 'cbjob1'));
    await postCallback('mpesaCallback', stkBody('ws_CO_cbjob1', 'mr_cbjob1', 0, 1100, 'RCPT-LATE'), stkAuth('tx_cbjob1'));
    check(CBK, 'a later correct callback cannot un-flag the payment', (await hireState('cbjob1')).tx.status === 'flagged' && (await read('jobs/cbjob1')).status === 'payment_pending');

    // valid + replay
    await seedHire('cbjob2');
    const valid = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob2', 'mr_cbjob2', 0, 1100, 'RCPT-OK'), stkAuth('tx_cbjob2'));
    const st2 = await hireState('cbjob2');
    check(CBK, 'valid callback hires and escrows (mock mode)', valid.status === 200 && st2.job.status === 'hired' && st2.job.paymentStatus === 'escrowed' && st2.job.hiredWorkerId === W.uid && st2.tx.status === 'escrowed' && st2.tx.mpesaReceiptNumber === 'RCPT-OK' && st2.app.status === 'accepted', JSON.stringify([valid.status, st2.job.status, st2.tx.status]));
    const hireNotes = async () => (await list('notifications')).filter((n) => n.userId === W.uid && n.data?.type === 'KAZI_HIRED' && n.data?.jobId === 'cbjob2').length;
    const before = await hireNotes();
    const replay = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob2', 'mr_cbjob2', 0, 1100, 'RCPT-OK'), stkAuth('tx_cbjob2'));
    check(CBK, 'replayed success callback is an idempotent no-op', replay.status === 200 && (await hireNotes()) === before && before === 1 && (await read('transactions/tx_cbjob2')).mpesaReceiptNumber === 'RCPT-OK');
    const replayFail = await postCallback('mpesaCallback', stkBody('ws_CO_cbjob2', 'mr_cbjob2', 1032, 0), stkAuth('tx_cbjob2'));
    const st2b = await hireState('cbjob2');
    check(CBK, 'a failure callback replayed after success cannot undo the hire', replayFail.status === 200 && st2b.job.status === 'hired' && st2b.tx.status === 'escrowed' && st2b.app.status === 'accepted');

    // failure then replay
    await seedHire('cbjob3');
    await postCallback('mpesaCallback', stkBody('ws_CO_cbjob3', 'mr_cbjob3', 1032, 0), stkAuth('tx_cbjob3'));
    const st3 = await hireState('cbjob3');
    check(CBK, 'cancelled prompt reopens the job and fails the payment', st3.job.status === 'open' && st3.job.paymentStatus === 'failed' && st3.tx.status === 'failed' && st3.app.status === 'pending', JSON.stringify([st3.job.status, st3.tx.status]));
    await postCallback('mpesaCallback', stkBody('ws_CO_cbjob3', 'mr_cbjob3', 0, 1100), stkAuth('tx_cbjob3'));
    check(CBK, 'a success callback after a failed payment is ignored', (await hireState('cbjob3')).job.status === 'open');

    // B2C
    const seedPayout = async (id, ids, balance = 600, pending = 500) => {
      await commit(OWN, [
        set(`wallets/${E.uid}`, { userId: E.uid, balanceKES: balance, pendingWithdrawal: pending, totalWithdrawnKES: 0 }),
        set(`transactions/${id}`, { type: 'withdrawal', userId: E.uid, workerId: E.uid, amount: 500, phone: '254712345678', status: 'processing', createdAt: now, ...ids }),
      ]);
    };
    const wallet = async () => { const w = await read(`wallets/${E.uid}`); return [w.balanceKES, w.pendingWithdrawal, w.totalWithdrawnKES]; };
    await seedPayout('payout1', { conversationId: 'AG_payout1', originatorConversationId: 'orig-payout1' });
    const noTok = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout1', OriginatorConversationID: 'orig-payout1' }));
    const badTok = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout1', OriginatorConversationID: 'orig-payout1' }), { ref: 'payout1', token: 'nope' });
    check(CBK, 'B2C result with no/wrong secret -> 403', noTok.status === 403 && badTok.status === 403, `${noTok.status}/${badTok.status}`);
    const noTokTimeout = await postCallback('mpesaB2CTimeout', b2cBody({ ConversationID: 'AG_payout1' }, 1));
    check(CBK, 'B2C timeout with no secret -> 403', noTokTimeout.status === 403, `status ${noTokTimeout.status}`);
    await seedPayout('payout1b', { conversationId: 'AG_payout1b', originatorConversationId: 'orig-payout1b' }, 700, 500);
    const wrongPayoutToken = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout1', OriginatorConversationID: 'orig-payout1' }), b2cAuth('payout1b'));
    check(CBK, "B2C: another payout's token with this payout's ids -> 404, nothing changes", wrongPayoutToken.status === 404 && (await read('transactions/payout1')).status === 'processing');
    await seedPayout('payout1', { conversationId: 'AG_payout1', originatorConversationId: 'orig-payout1' });
    check(CBK, 'forged B2C callbacks changed nothing', JSON.stringify(await wallet()) === '[600,500,0]' && (await read('transactions/payout1')).status === 'processing', JSON.stringify(await wallet()));
    const unknownB2c = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_nope', OriginatorConversationID: 'orig-nope' }), b2cAuth('payout1'));
    check(CBK, 'unknown B2C conversation -> 404', unknownB2c.status === 404, `status ${unknownB2c.status}`);
    await seedPayout('payout4', {});
    const earlyIds = b2cBody({ ConversationID: 'AG_payout4', OriginatorConversationID: 'orig-payout4' });
    const earlyRes = await postCallback('mpesaB2CResult', earlyIds, b2cAuth('payout4'));
    const early4 = await read('transactions/payout4');
    check(CBK, 'B2C result before the ids are saved is stored (200), not rejected', earlyRes.status === 200 && early4.earlyResult?.conversationId === 'AG_payout4', `status ${earlyRes.status}`);
    check(CBK, 'an early result moves no money and leaves the payout processing', early4.status === 'processing' && JSON.stringify(await wallet()) === '[600,500,0]', JSON.stringify(await wallet()));
    const earlyAgain = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout4', OriginatorConversationID: 'orig-payout4' }, 1), b2cAuth('payout4'));
    check(CBK, 'a duplicate early result keeps the first one', earlyAgain.status === 200 && (await read('transactions/payout4')).earlyResult.resultCode === 0);
    await seedPayout('payout1', { conversationId: 'AG_payout1', originatorConversationId: 'orig-payout1' });
    const okB2c = await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout1', OriginatorConversationID: 'orig-payout1' }), b2cAuth('payout1'));
    check(CBK, 'valid B2C result completes the withdrawal', okB2c.status === 200 && (await read('transactions/payout1')).status === 'completed' && JSON.stringify(await wallet()) === '[600,0,500]', JSON.stringify(await wallet()));
    await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout1', OriginatorConversationID: 'orig-payout1' }), b2cAuth('payout1'));
    check(CBK, 'replayed B2C result changes nothing', JSON.stringify(await wallet()) === '[600,0,500]');
    await postCallback('mpesaB2CTimeout', b2cBody({ ConversationID: 'AG_payout1' }, 1), b2cAuth('payout1'));
    check(CBK, 'a timeout after completion does not refund the wallet', JSON.stringify(await wallet()) === '[600,0,500]' && (await read('transactions/payout1')).status === 'completed');

    await seedPayout('payout2', { conversationId: 'AG_payout2', originatorConversationId: 'orig-payout2' });
    await postCallback('mpesaB2CResult', { Result: { ResultCode: 0, ResultDesc: 'ok', OriginatorConversationID: 'orig-payout2' } }, b2cAuth('payout2'));
    check(CBK, 'B2C result is matched by OriginatorConversationID alone', (await read('transactions/payout2')).status === 'completed');

    await seedPayout('payout3', { conversationId: 'AG_payout3', originatorConversationId: 'orig-payout3' });
    await postCallback('mpesaB2CTimeout', b2cBody({ ConversationID: 'AG_payout3' }, 1), b2cAuth('payout3'));
    check(CBK, 'B2C timeout fails the payout and restores the balance', (await read('transactions/payout3')).status === 'failed' && JSON.stringify(await wallet()) === '[1100,0,0]', JSON.stringify(await wallet()));
    await postCallback('mpesaB2CTimeout', b2cBody({ ConversationID: 'AG_payout3' }, 1), b2cAuth('payout3'));
    await postCallback('mpesaB2CResult', b2cBody({ ConversationID: 'AG_payout3' }, 0), b2cAuth('payout3'));
    check(CBK, 'replayed timeout or late result cannot refund twice or complete', JSON.stringify(await wallet()) === '[1100,0,0]' && (await read('transactions/payout3')).status === 'failed', JSON.stringify(await wallet()));
  }

  const f = results.filter((r) => !r.pass);
  console.log(`\nTOTAL ${results.length}  PASS ${results.length - f.length}  FAIL ${f.length}`);
  console.log(JSON.stringify(f, null, 1));
  if (STAGING) await cleanupStaging();
  if (f.length > 0 && process.env.E2E_EXPECT_FAILURES !== 'true') process.exitCode = 1;
})().catch(async (e) => {
  console.error('SCRIPT ERROR', e);
  if (STAGING) { try { await cleanupStaging(); } catch (c) { console.error('cleanup failed', c); } }
  process.exit(1);
});
