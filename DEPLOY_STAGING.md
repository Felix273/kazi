# Deploying and testing Kazi on staging

Staging project: `kazi-staging` (alias `staging` in `.firebaserc`). Nothing here touches `kazi-e81ea`.
Run every command from the `kazi/` directory unless stated. Never run a deploy without `--project kazi-staging`.

## 0. One-time setup

1. Create the Firebase project `kazi-staging` on the Blaze plan (functions need billing for outbound calls to Daraja).
2. Enable: Cloud Firestore (production mode), Authentication (Email/Password for the e2e suite, Phone for manual tests), Cloud Functions, Cloud Build, Artifact Registry.
3. Create a service account for tests (roles: *Cloud Datastore User*, *Firebase Authentication Admin*) and download its key outside the repo, e.g. `~/keys/kazi-staging-sa.json`.
4. Copy the web API key from Project settings.
5. Create the functions env file (git-ignored):

   ```bash
   cp functions/env.staging.template functions/.env.kazi-staging
   $EDITOR functions/.env.kazi-staging      # fill in placeholders only with sandbox values
   ```

6. Install: `cd functions && npm ci && cd ..`.
7. The Flutter app and the admin dashboard are hard-wired to `kazi-e81ea` (see "Hard-coded project/region" below). A staging app build needs `flutterfire configure --project kazi-staging` into a separate options file; that is not set up yet.

## 1. Deploy rules, indexes and functions

```bash
firebase use staging                              # or pass --project kazi-staging on every command
firebase deploy --only firestore:rules,firestore:indexes --project kazi-staging
firebase deploy --only storage --project kazi-staging            # storage.rules
firebase deploy --only functions --project kazi-staging
firebase functions:list --project kazi-staging                   # every function, with region
firebase firestore:indexes --project kazi-staging                # deployed composite indexes
```

Functions read their configuration from `functions/.env.kazi-staging` at deploy time. Changing `MPESA_MOCK` needs a redeploy of functions.

## 2. Check the region matches the Flutter client

```bash
fn=$(sed -n "s/^const REGION = '\(.*\)';/\1/p" functions/index.js)
echo "functions REGION: $fn"
echo "Flutter regions:   $(grep -rhoE "region: '[a-z0-9-]+'" lib | sort -u | tr '\n' ' ')"
echo "Dashboard region:  $(grep -hoE 'getFunctions\(app, "[a-z0-9-]+"' admin-dashboard/lib/firebase.ts)"
grep -rhoE "region: '[a-z0-9-]+'" lib | sort -u | grep -v "region: '$fn'" && echo MISMATCH || echo "OK: Flutter matches"
firebase functions:list --project kazi-staging | grep -v "$fn" || echo "OK: every deployed function is in $fn"
```

Expected: `OK: Flutter matches` and `OK: every deployed function is in europe-west1`.

## 3. Run the e2e suite against staging

The suite creates only `e2e-*@test.local` accounts and jobs titled `TEST – E2E check…`, and deletes everything those accounts own before and after the run. The script refuses any project that is not `kazi-staging`.

Staging functions must have `MPESA_MOCK=true` for this suite (the script probes this first and aborts otherwise).

```bash
# guard tests (no network): refusal for real projects, staging allowlist, missing credentials
(cd functions && node --test test/backendGuard.test.js)

STAGING=true \
GCLOUD_PROJECT=kazi-staging \
STAGING_WEB_API_KEY=<staging-web-api-key> \
GOOGLE_APPLICATION_CREDENTIALS=$HOME/keys/kazi-staging-sa.json \
node functions/e2e/e2e.mjs
```

Expected: `TOTAL 185  PASS 185  FAIL 0`, lines `staging cleanup: …` before and after, exit code 0. On failure the script still cleans up and exits 1.

Emulator run (no credentials):

```bash
MPESA_MOCK=true firebase emulators:start --only auth,firestore,functions --project demo-kazi-e2e &
node functions/e2e/e2e.mjs
```

## 4. Fee migration dry run

`functions/scripts/migrateJobFees.js` only runs against the emulator (project `demo-*` or `FIRESTORE_EMULATOR_HOST` set) and defaults to a dry run. It refuses staging and production.

```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node functions/scripts/migrateJobFees.js          # dry run
FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node functions/scripts/migrateJobFees.js --apply  # emulator only
```

Open question: there is no supported way to load a copy of staging data into the emulator (a `gcloud firestore export` is not importable by the emulator). Take a backup before any manual change on staging:

```bash
gcloud firestore export gs://<staging-backup-bucket>/$(date +%Y%m%d) --project kazi-staging
```

Running the dry run on real staging documents needs either a read-only copy script or a deliberate dry-run-only exception in `backendGuard.js`.

## 5. After deploying: what to check in the Firebase console (project kazi-staging)

- **Functions → Dashboard/Health:** every function in section "Deploy inventory" is listed, region `europe-west1`, runtime Node.js 20, no failed deploys.
- **Functions → Logs**, severity `Error`, last hour. Look for:
  - `Unhandled error` (code bugs).
  - `The query requires an index` (missing composite index; the log contains a creation link).
  - `Missing configuration` or `M-Pesa … is not configured` (empty `.env.kazi-staging` values).
  - `FCM send failed` (informational for test users without tokens).
- **Firestore → Indexes:** all indexes from `firestore.indexes.json` show *Enabled* (builds can take minutes). Any index prompt means a query not covered by the file; add it and redeploy.
- **Firestore → Rules:** the published rules timestamp is the deploy time; the Rules playground rejects a job create whose `employerPaysKES` does not equal `salaryKES × 1.10`.
- **Authentication:** Email/Password and Phone providers enabled; no `e2e-*@test.local` users left after a run.
- **Firestore → Data:** no documents titled `TEST – E2E check…` left after a run.

## Deploy inventory

### Cloud Functions (region `europe-west1`, `functions/index.js`)

| Kind | Functions |
|---|---|
| Callable | `initiateSTKPush`, `mockHireApplicant` (needs `MPESA_MOCK=true`), `recordCheckIn`, `recordCheckOut`, `cancelHiredJob`, `processJobPayment`, `initiateB2CPayout`, `initiateBoostPayment`, `sendNotification`, `sendBulkNotification` (admin), `alertAdmin`, `reviewUserVerification` (admin), `fileDispute`, `resolveDispute` (admin), `sendEmailOtp`, `verifyEmailOtp` |
| HTTP (public, called by Daraja) | `mpesaCallback`, `mpesaB2CResult`, `mpesaB2CTimeout` |
| Firestore triggers | `notifyNearbyJobSeekers` (jobs), `notifyChatRecipient` (chats/messages), `triggerRatingPrompt` (jobs update), `onJobCancelled` (jobs update), `updateAverageRating` (ratings create) |

Also deployed with the source but not exported: `functions/feeConfig.js`, `functions/scripts/*`, `functions/e2e/*`.

### Rules and indexes

- `firestore.rules` (fee consistency check mirrors `functions/feeConfig.js`).
- `storage.rules`.
- `firestore.indexes.json`: 17 composite indexes (jobs ×4, applications ×6, transactions, ratings ×2, checkins, chats, disputes ×3).
- Queries that rely on automatic single-field index merging (no composite file entry): applications `jobId ==` + `status in [...]`, transactions `jobId ==` + `type ==`, `checkoutRequestId ==`, `conversationId ==`. Confirm in the logs after the first run.

### Environment values read by the functions

| Variable | Used for | Required when |
|---|---|---|
| `MPESA_MOCK` | instant payments, enables `mockHireApplicant` | `true` for e2e, `false` for Daraja |
| `MPESA_ENV` | `sandbox` or `production` base URL | always (defaults to sandbox when unset) |
| `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET` | Daraja OAuth token | STK and B2C |
| `MPESA_SHORTCODE`, `MPESA_PASSKEY`, `MPESA_CALLBACK_URL` | STK push | `MPESA_MOCK=false` |
| `MPESA_B2C_SHORTCODE`, `MPESA_B2C_INITIATOR`, `MPESA_B2C_SECURITY_CREDENTIAL`, `MPESA_B2C_RESULT_URL`, `MPESA_B2C_TIMEOUT_URL` | withdrawals | `MPESA_MOCK=false` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `OTP_FROM_NAME`, `OTP_FROM_EMAIL` | email OTP | email login |

These come from a plain `.env` file shipped with the deployment, not Secret Manager. For production, move the Daraja secrets and SMTP password to Secret Manager.

### Test and deploy prerequisites outside the repo

- Daraja sandbox app (consumer key/secret, STK shortcode and passkey, B2C shortcode, initiator and certificate-encrypted security credential).
- Public HTTPS callback URLs (the three HTTP functions above).
- Service-account key and web API key for the staging e2e run.
- An admin user with the custom claim `admin: true` for dispute resolution and verification review.

### Where the code assumes mock payments

- `functions/index.js`: `isMockPayments()` (line 46); `initiateSTKPush` finalises hiring immediately; `mockHireApplicant` (demo receipts `DEMO-…`, `isDemo: true`); `initiateB2CPayout` completes instantly and never calls Daraja; `initiateBoostPayment` finalises instantly.
- Flutter: `PaymentService.mockHireApplicant`; `view_applicants_screen.dart` (copy mentioning `MPESA_MOCK`, and the `mock_completed` status).
- Money that has only ever run in mock mode: escrow, release, `platform_fee`, refunds, employer withdrawals, B2C settle and failure. Refunds and releases are Firestore wallet entries; nothing reverses or sends money through Daraja except B2C withdrawals.
- The e2e suite (emulator and staging) needs mock mode.

### Hard-coded project and region

- Region `europe-west1`: `functions/index.js:14` (`REGION`); Flutter `lib/main.dart:74` and the services `dispute_service`, `otp_service`, `admin_service`, `checkin_service`, `boost_service`, `job_exit_service`, `payment_service`; `admin-dashboard/lib/firebase.ts:18`; `functions/e2e/e2e.mjs` URLs.
- Project `kazi-e81ea`: `.firebaserc` default; `lib/firebase_options.dart`; `android/app/google-services.json`; `admin-dashboard/lib/firebase.ts` fallbacks (lines 8–10, overridable with `NEXT_PUBLIC_FIREBASE_*`); `scripts/run_emulators.sh`.
- Emulator ports `9099`, `8181`, `5002` in `lib/main.dart`, `firebase.json` and `e2e.mjs`.
- Fee percentages: `functions/feeConfig.js`, `firestore.rules`, `lib/constants/app_constants.dart` (kept in sync by `test/fee_parity_test.dart`).

---

# Daraja sandbox (manual)

Use only the Daraja **sandbox**. Set `MPESA_MOCK=false` and `MPESA_ENV=sandbox` in `functions/.env.kazi-staging`, then redeploy:

```bash
firebase deploy --only functions --project kazi-staging
```

(The automated e2e suite then fails its mock-payments probe. Switch back to `MPESA_MOCK=true` and redeploy to run it.)

## A. Callback URLs

1. In the Daraja portal, for the sandbox app set the STK callback to
   `https://europe-west1-kazi-staging.cloudfunctions.net/mpesaCallback`.
   The URL is sent with each request from `MPESA_CALLBACK_URL`, so it must match the env file.
2. For B2C set the result and timeout URLs to `…/mpesaB2CResult` and `…/mpesaB2CTimeout` (also read from `MPESA_B2C_RESULT_URL` and `MPESA_B2C_TIMEOUT_URL`).
3. Check reachability: `curl -s -X POST -H 'content-type: application/json' -d '{}' https://europe-west1-kazi-staging.cloudfunctions.net/mpesaCallback` returns HTTP 400 `Invalid callback`. A 403 or 404 means the function is not deployed or not public.
4. These callbacks do not authenticate the caller. Keep them on staging only until a verification step is added.

## B. Amounts to test

The employer is charged `salary × 1.10`, rounded to a whole KES. The worker earns `salary × 0.95`; the platform fee is `salary × 0.15`.

| Salary | STK amount | Worker wallet | Platform fee | Purpose |
|---|---|---|---|---|
| 10 | 11 | 9.5 | 1.5 | smallest realistic amount; confirms rounding of the STK amount |
| 100 | 110 | 95 | 15 | normal |
| 1000 | 1100 | 950 | 150 | matches the e2e suite |
| 5000 | 5500 | 4750 | 750 | enough balance to try several B2C withdrawals (minimum 50) |

Use the Daraja sandbox test MSISDN and PIN from the portal for the phone prompts.

## C. STK push, step by step

For each step, open Firestore → Data in kazi-staging.

1. **Hire (employer taps hire, enters the sandbox phone).** Before the prompt is answered:
   - `jobs/{jobId}`: `status: payment_pending`, `paymentStatus: pending`, `pendingWorkerId`, `escrowTransactionId`, `escrowAmountKES` equal to the STK amount, and `employerPaysKES`, `workerEarnsKES`, `platformFeeKES` recomputed from the salary.
   - `applications/{jobId}_{workerUid}`: `status: payment_pending`.
   - `transactions/{id}` (`type: job_payment`): `status: pending`, `amount`, `phone` (254…), `checkoutRequestId`, `merchantRequestId`.
2. **Customer approves the prompt (callback `ResultCode 0`).**
   - Job: `status: hired`, `paymentStatus: escrowed`, `hiredWorkerId`, `hiredApplicationId`, `hiredAt`; `pendingWorkerId` is gone.
   - Application: `accepted`; other applicants `declined` and each has an `application_declined` notification.
   - Transaction: `status: escrowed`, `mpesaReceiptNumber` set.
   - `chats/{jobId}_{workerUid}` exists; the worker has a `KAZI_HIRED` notification.
3. **Customer cancels the prompt, or the sandbox returns a failure code.**
   - Job back to `status: open`, `paymentStatus: failed`, `pendingWorkerId`, `escrowTransactionId`, `escrowAmountKES` removed.
   - Application back to `pending`; transaction `status: failed` with `failureReason`; no chat.
4. **Callback replay.** Re-send the same successful callback body (copy it from the function logs) with curl. Expected: the job stays `hired`, there is one chat, the transaction is unchanged and the worker has one `KAZI_HIRED` notification.
5. **Check-in at the job location (within 600 m).** Job `workStatus: in_progress`, `checkInTime`; application `in_progress`; a `checkins` row `type: check_in`; the employer has a `checkin` notification.
6. **Check-out (within 800 m).**
   - Job `status: completed`, `paymentStatus: released`, `completedAt`.
   - `wallets/{workerUid}.balanceKES` increased by the worker amount (950 for salary 1000), `totalEarnedKES` likewise.
   - `transactions/earning_{jobId}`: `amount` 950.
   - `transactions/platform_fee_{jobId}`: `type: platform_fee`, `amount` 150, `userId: platform`.
   - `users/{workerUid}.totalJobsCompleted` +1; application `completed`.
   - Both parties have notifications (`job_completed`, `KAZI_PAYMENT`) and rating prompts.
7. **Repeat check-out and manual release.** Both must fail; wallet and ledger rows stay unchanged.

## D. Refund, then an employer B2C withdrawal

1. Create and hire a job with salary 1000 (steps C1–C2), but do **not** check in.
2. As the employer, tap **Cancel job** on the job detail and confirm.
   - Job: `status: cancelled`, `paymentStatus: refunded`, `refundedAmountKES: 1100`.
   - `wallets/{employerUid}.balanceKES` = 1100 (plus any earlier balance).
   - `transactions/refund_{escrowTransactionId}`: `type: refund`, `amount: 1100`, `userId` = the employer.
   - The escrow transaction `job_payment` now `status: refunded`.
   - Application `cancelled`; the worker has a `job_cancelled` notification.
   - Money did **not** move through Daraja: the refund is a wallet credit only.
3. Open **Wallet** (employer nav). Expect balance KES 1,100 and a "Job refund" row with a plus sign.
4. Tap **Withdraw**, enter 500 and the sandbox phone, confirm.
   - Immediately: `wallets/{employerUid}`: `balanceKES` 600, `pendingWithdrawal` 500.
   - New `transactions/{id}`: `type: withdrawal`, `amount: 500`, `status: processing`, `conversationId`, `originatorConversationId`.
5. When Daraja posts to `mpesaB2CResult` with `ResultCode 0`:
   - Transaction `status: completed`, `resultDescription`, `completedAt`.
   - Wallet: `pendingWithdrawal` 0, `totalWithdrawnKES` 500, `balanceKES` still 600.
6. Failure paths:
   - A failed or timed-out result (`mpesaB2CTimeout` or a non-zero `ResultCode`): transaction `failed`, `balanceKES` restored to 1100, `pendingWithdrawal` 0.
   - Amount below 50: rejected with `Minimum withdrawal is KES 50`; amount above the balance: `Insufficient wallet balance`; both leave the wallet untouched.
   - Missing B2C env values: the call fails, the wallet is restored and the transaction `failed` with `Missing configuration: …`.
7. Invariant after every step: `balanceKES + pendingWithdrawal + totalWithdrawnKES` equals the total ever credited to that wallet. Re-delivering the result callback must change nothing (the code ignores a payout already `completed` or `failed`).
