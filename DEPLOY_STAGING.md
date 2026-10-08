# Deploying and testing Kazi on staging

Staging project: `kazi-staging` (alias `staging` in `.firebaserc`). Nothing here touches `kazi-e81ea`.
Run every command from the `kazi/` directory unless stated. Never run a deploy without `--project kazi-staging`.

## 0. One-time setup

1. Create the Firebase project `kazi-staging` on the Blaze plan (functions need billing for outbound calls to Daraja).
2. Enable: Cloud Firestore (production mode), Authentication (Email/Password for the e2e suite, Phone for manual tests), Cloud Functions, Cloud Build, Artifact Registry.
3. Create a service account for tests (roles: *Cloud Datastore User*, *Firebase Authentication Admin*) and download its key outside the repo, e.g. `~/keys/kazi-staging-sa.json`.
4. Copy the web API key from Project settings.
5. Create the functions env file (git-ignored). It holds non-secret configuration only:

   ```bash
   cp functions/env.staging.template functions/.env.kazi-staging
   $EDITOR functions/.env.kazi-staging      # fill in placeholders only with sandbox values
   ```

6. Set the secrets in Secret Manager (section "Secrets" below) before the first functions deploy.

7. Install: `cd functions && npm ci && cd ..`.
8. Pointing the app and dashboard at staging: see "Staging builds" below.

## Secrets (Secret Manager)

Eight values are secrets, declared with `defineSecret` in `functions/index.js` and bound only to the functions that read them:

| Secret | Bound to |
|---|---|
| `MPESA_CALLBACK_SECRET` | `initiateSTKPush`, `initiateBoostPayment`, `initiateB2CPayout` (put in the URLs we give Daraja); `mpesaCallback`, `mpesaB2CResult`, `mpesaB2CTimeout` (verify it) |
| `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET` | `initiateSTKPush`, `initiateBoostPayment`, `initiateB2CPayout` |
| `MPESA_PASSKEY` | `initiateSTKPush`, `initiateBoostPayment` |
| `MPESA_B2C_INITIATOR`, `MPESA_B2C_SECURITY_CREDENTIAL` | `initiateB2CPayout` |
| `SMTP_USER`, `SMTP_PASSWORD` | `sendEmailOtp` |

Set each one (the CLI prompts for the value, which is not echoed; do not pass secrets as command arguments):

```bash
for name in MPESA_CONSUMER_KEY MPESA_CONSUMER_SECRET MPESA_PASSKEY \
            MPESA_B2C_INITIATOR MPESA_B2C_SECURITY_CREDENTIAL SMTP_USER SMTP_PASSWORD; do
  firebase functions:secrets:set "$name" --project kazi-staging
done

# Unguessable key for the per-request callback tokens, generated and stored without ever being displayed:
openssl rand -hex 32 | firebase functions:secrets:set MPESA_CALLBACK_SECRET --project kazi-staging --data-file -
```

Notes:
- Do not also define these names in `functions/.env.kazi-staging`; the template leaves them out.
- Deploying grants each function's service account access to the secrets it is bound to (the CLI asks for confirmation on first use). The `--data-file -` stdin form and the access grant are from the Firebase CLI documentation and have not been run here.
- Rotate with `firebase functions:secrets:set <NAME>` again, then redeploy the functions that use it. After rotating `MPESA_CALLBACK_SECRET`, in-flight STK/B2C requests carry tokens made with the old key and their callbacks will be rejected (403).
- Callback URLs carry `ref` (our record id) and `token` (HMAC-SHA256 of the request kind and ref, keyed with `MPESA_CALLBACK_SECRET`), not the secret itself. A token authenticates one payment or payout only. Our code never logs URLs, tokens or raw error objects (`safeError()`), but Google's own request logs may record the query string, so restrict log access.
- Emulator: put `NAME=value` lines in `functions/.secret.local` (git-ignored) or export the variables before starting the emulators. The e2e suite needs `MPESA_CALLBACK_SECRET=e2e-local-secret` (see section 3).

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

Emulator run (no credentials). The functions and the suite must share the callback secret:

```bash
MPESA_MOCK=true MPESA_CALLBACK_SECRET=e2e-local-secret \
  firebase emulators:start --only auth,firestore,functions --project demo-kazi-e2e &
node functions/e2e/e2e.mjs                 # E2E_CALLBACK_SECRET defaults to e2e-local-secret
```

On staging the callback checks run only when `E2E_CALLBACK_SECRET` is set to the staging secret (read it from the Cloud console; it is not printed anywhere by these scripts). Without it that section is skipped.

## 4. Fee migration dry run

`functions/scripts/migrateJobFees.js` lists open jobs whose fee fields do not match `salaryKES`.

- **Emulator** (project `demo-*` or `FIRESTORE_EMULATOR_HOST` set): dry run by default, `--apply` writes.
- **Staging** (`STAGING=true`, project `kazi-staging`): dry run only. `--apply` is refused for any target except the emulator, and the dry-run code path contains no write calls (covered by `functions/test/migrateGuard.test.js`).
- Production is refused.

Staging needs a service account that can only read Firestore:

```bash
gcloud iam service-accounts create kazi-migration-viewer --project kazi-staging
gcloud projects add-iam-policy-binding kazi-staging \
  --member serviceAccount:kazi-migration-viewer@kazi-staging.iam.gserviceaccount.com \
  --role roles/datastore.viewer
gcloud iam service-accounts keys create ~/keys/kazi-staging-viewer.json \
  --iam-account kazi-migration-viewer@kazi-staging.iam.gserviceaccount.com

STAGING=true GCLOUD_PROJECT=kazi-staging \
GOOGLE_APPLICATION_CREDENTIALS=$HOME/keys/kazi-staging-viewer.json \
node functions/scripts/migrateJobFees.js
```

Before reading, the script checks the key is a `service_account` key and asks Google (`testIamPermissions`) whether it has `datastore.entities.create`, `.update` or `.delete` (refuses if any is granted) and `.get`/`.list` (refuses if missing). If that check cannot run, it refuses. The role name `roles/datastore.viewer` and its permission set are from the Google IAM documentation and were not run against a real project.

Emulator run:

```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node functions/scripts/migrateJobFees.js          # dry run
FIRESTORE_EMULATOR_HOST=127.0.0.1:8181 GCLOUD_PROJECT=demo-kazi-e2e node functions/scripts/migrateJobFees.js --apply  # emulator only
```

If the dry run on staging lists jobs, fix them in staging by a deliberate, reviewed step (for example editing the documents in the console); the script will not do it. Take a backup first:

```bash
gcloud firestore export gs://<staging-backup-bucket>/$(date +%Y%m%d) --project kazi-staging
```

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

## Staging builds (Flutter app and dashboard)

Defaults are unchanged: with no extra flags the app still uses `android/app/google-services.json` (production) and the dashboard still uses its existing values.

### Files and values to create in the kazi-staging console

| What | Where to get it | Where it goes (never commit real values) |
|---|---|---|
| Android app, package `com.kazi.app`, with your debug SHA-1/SHA-256 | Project settings → Your apps → Add app → Android | download `google-services.json`; keep it outside the repo (e.g. `~/keys/kazi-staging-google-services.json`) |
| API key, app id and sender id of that Android app | same page | `lib/firebase_options_staging.dart` (replace the `REPLACE_…` placeholders; or run `flutterfire configure --project kazi-staging`) |
| Web app | Project settings → Your apps → Add app → Web | `admin-dashboard/.env.staging` (copy `.env.staging.example`) |
| iOS app (only if iOS is added later) | Add app → iOS | `GoogleService-Info.plist` + iOS options in `lib/firebase_options_staging.dart` |
| Authentication providers, Firestore database (production mode; deploy the rules), Cloud Messaging | console | n/a |
| An admin user with custom claim `admin: true` | Admin SDK (`auth.setCustomUserClaims`) | n/a |

### Flutter (Android)

```bash
flutter run --dart-define=KAZI_FIREBASE_ENV=staging            # add --dart-define=KAZI_USE_FIREBASE_EMULATORS=true for the emulator
```

- `KAZI_FIREBASE_ENV=staging` passes `lib/firebase_options_staging.dart` to `Firebase.initializeApp`. Placeholders left in place make the app stop at startup with a clear error rather than falling back to another project.
- The debug banner shows the project the app is actually connected to (`REAL BACKEND · kazi-staging`, red).
- On Android the google-services plugin initialises the default Firebase app from `android/app/google-services.json` before Dart runs. Explicit options that differ from that file make `Firebase.initializeApp` fail with `duplicate-app` (the app cannot silently use production). For a staging run, temporarily place the staging file there:

  ```bash
  cp android/app/google-services.json /tmp/kazi-google-services.backup      # your current file, whatever it holds
  cp ~/keys/kazi-staging-google-services.json android/app/google-services.json
  flutter run --dart-define=KAZI_FIREBASE_ENV=staging
  cp /tmp/kazi-google-services.backup android/app/google-services.json      # restore; do not use `git checkout` (it would drop local edits)
  ```

  A proper fix is a Gradle product flavor with `android/app/src/staging/google-services.json`; it was not added because it changes how every existing build is invoked.
- Not run here: building or launching the Android app against staging.

### Admin dashboard

```bash
cd admin-dashboard
cp .env.staging.example .env.staging     # fill in the web app values
npm run dev:staging                       # or: npm run build:staging
```

With `NEXT_PUBLIC_KAZI_ENV=staging` every Firebase value must come from the env and the project id must be `kazi-staging`; a missing value fails the build instead of using the production defaults in `lib/firebase.ts`. `npm run dev` and `npm run build` behave as before. The dashboard has no on-screen project banner.

## Deploy inventory

### Cloud Functions (region `europe-west1`, `functions/index.js`)

| Kind | Functions |
|---|---|
| Callable | `initiateSTKPush`, `mockHireApplicant` (needs `MPESA_MOCK=true`), `recordCheckIn`, `recordCheckOut`, `cancelHiredJob`, `processJobPayment`, `initiateB2CPayout`, `initiateBoostPayment`, `sendNotification`, `sendBulkNotification` (admin), `alertAdmin`, `reviewUserVerification` (admin), `fileDispute`, `resolveDispute` (admin), `sendEmailOtp`, `verifyEmailOtp` |
| HTTP (public, called by Daraja) | `mpesaCallback`, `mpesaB2CResult`, `mpesaB2CTimeout` |
| Firestore triggers | `notifyNearbyJobSeekers` (jobs), `notifyChatRecipient` (chats/messages), `triggerRatingPrompt` (jobs update), `onJobCancelled` (jobs update), `updateAverageRating` (ratings create) |
| Scheduled | `flagStuckPayouts` every 15 minutes (needs the Cloud Scheduler and Pub/Sub APIs on the Blaze plan) |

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
| `MPESA_SHORTCODE`, `MPESA_CALLBACK_URL` | STK push | `MPESA_MOCK=false` |
| `MPESA_B2C_SHORTCODE`, `MPESA_B2C_RESULT_URL`, `MPESA_B2C_TIMEOUT_URL` | withdrawals | `MPESA_MOCK=false` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `OTP_FROM_NAME`, `OTP_FROM_EMAIL` | email OTP | email login |
| `MPESA_VERIFY_WITH_DARAJA` | optional Daraja confirmation hook (stub) | optional |
| `PAYOUT_STUCK_MINUTES` | age after which a `processing` withdrawal is flagged (default 30) | optional |
| the eight secrets above | credentials | see "Secrets" |

The first three rows and the last row of non-secret values come from `functions/.env.<project>`. The credentials listed under "Secrets" come from Secret Manager and are not in the env file. Optional flag: `MPESA_VERIFY_WITH_DARAJA=true` turns on the Daraja status-query hook, which is a stub (mock mode passes; real payments are flagged for review because the query is not implemented).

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
- Project `kazi-e81ea`: `.firebaserc` default; `lib/firebase_options.dart`; `android/app/google-services.json`; `admin-dashboard/lib/firebase.ts` fallbacks (overridable with `NEXT_PUBLIC_FIREBASE_*`; replaced entirely when `NEXT_PUBLIC_KAZI_ENV=staging`); `scripts/run_emulators.sh`. Staging counterparts: `lib/firebase_options_staging.dart` (placeholders) and `admin-dashboard/.env.staging.example`.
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

1. Set `MPESA_CALLBACK_URL` in the env file to `https://europe-west1-kazi-staging.cloudfunctions.net/mpesaCallback` (no query). For every STK push the function creates the `transactions` record first and appends `?ref=<transaction id>&token=<HMAC>` to the URL it sends Daraja. (Daraja assumption: the per-request `CallBackURL` is honoured with its query string intact. The Daraja `CheckoutRequestID` cannot be signed because it does not exist until Daraja answers, so the MAC covers our own record id and the callback must also carry the `CheckoutRequestID` stored on that record.)
2. For B2C set `MPESA_B2C_RESULT_URL` and `MPESA_B2C_TIMEOUT_URL` the same way (`…/mpesaB2CResult`, `…/mpesaB2CTimeout`, no query); `ref` is the payout record id.
3. Check the guard without revealing the token:
   - `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://europe-west1-kazi-staging.cloudfunctions.net/mpesaCallback` must print `403`.
   - A `404` or a Google error page means the function is not deployed or not public.
4. Callbacks are matched to a pending record we created: STK by `CheckoutRequestID` (and `MerchantRequestID`), B2C by `ConversationID` or `OriginatorConversationID`. Unknown ids get 404; replays are no-ops. A paid amount different from the job's `escrowAmountKES` sets the payment to `flagged` (and creates an `adminAlerts` row of type `payment_flagged`) instead of hiring.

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
7. **Forged and mismatched callbacks.** Post the same callback body without `ref`/`token` (expect 403, nothing changes), with another request's token (403), or with a valid token but a different `CheckoutRequestID` in the body (404), with an unknown `CheckoutRequestID` (expect 404), and with `Amount` different from the job's `escrowAmountKES` (expect the transaction `flagged`, `paidAmountKES` and `expectedAmountKES` set, an `adminAlerts` row, and the job still `payment_pending`).
8. **Repeat check-out and manual release.** Both must fail; wallet and ledger rows stay unchanged.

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

## Daraja assumptions in the callback code

None of these has been verified against Daraja. Confirm each in the sandbox before trusting it.

1. STK callbacks arrive as `Body.stkCallback` with `CheckoutRequestID`, `MerchantRequestID`, `ResultCode`, `ResultDesc` and, on success, `CallbackMetadata.Item` entries named `Amount` and `MpesaReceiptNumber`.
2. The `Amount` in a successful callback is the amount we asked for, as a number comparable with `escrowAmountKES`. A success callback without `Amount` is flagged.
3. B2C results arrive as `Result` with `ResultCode`, `ConversationID` and `OriginatorConversationID`; the timeout callback has the same shape (a missing `ResultCode` counts as failure).
4. Daraja posts to the per-request callback URLs with the query string intact and sends no signature or auth header, so the per-request token is the only authentication.
5. Daraja does not need a non-200 response to stop retrying; unknown and replayed callbacks are answered 404 and 200 respectively.
6. A B2C result can arrive before we have saved Daraja's `ConversationID`. It is kept on the payout (`earlyResult`) and applied when the ids are saved and match; a mismatch, or no match within `PAYOUT_STUCK_MINUTES`, sets the payout to `needs_review`. Which ids Daraja puts in the response and in the result is assumed to be the same pair.
7. The STK status-query endpoint (`/mpesa/stkpushquery/v1/query`) is a TODO in `functions/mpesaSecurity.js`; the flag `MPESA_VERIFY_WITH_DARAJA` fails closed for real payments until it is implemented.

## Stuck withdrawals (`needs_review`)

`flagStuckPayouts` (every 15 minutes) and the B2C request handler never refund or retry money automatically. A withdrawal moves to `status: needs_review` with `flagReason`, `flaggedAt` and an `adminAlerts` row of type `payout_needs_review` when:

| `flagReason` | Meaning | Wallet state |
|---|---|---|
| `no_conversation_id` | still `processing` after the threshold and Daraja's ids were never saved | balance reduced, `pendingWithdrawal` holds the amount |
| `no_result` | ids saved but no result or timeout callback arrived | same |
| `early_result_unmatched` | a result arrived before the ids and no ids were ever saved | same |
| `early_result_mismatch` | the saved ids differ from the early result's | same |
| `request_outcome_unknown` | the B2C request timed out or failed without a definite Daraja answer (anything other than a 4xx or an error before sending) | same |

What an admin does: check the transaction in the Daraja portal (by `conversationId` or the time and amount), then either wait (a late result still settles a `needs_review` payout automatically) or edit the payout and wallet by hand. Requests Daraja rejected with a 4xx, or that failed before being sent, are refunded to the wallet automatically because no money left.

## Repo hygiene

Enable the pre-commit hook once per clone:

```bash
git config core.hooksPath .githooks
```

It rejects `.env`/`.env.*` files (templates named `*.example` are allowed), `.secret.*` files, `*.pem`/`*.p12`/`*.pfx`, and any `.json` file with a `private_key` field (a service-account key under any name). It prints file names only, never contents. If `gitleaks` is installed it also scans the staged changes (`gitleaks git --pre-commit --staged --redact`, or `gitleaks protect --staged --redact` on older versions); without it the hook prints `gitleaks not installed: secret scan skipped.` and carries on. Install gitleaks from <https://github.com/gitleaks/gitleaks#installing>. Hook behaviour and the `.gitignore` entries are covered by `node --test functions/test/repoHygiene.test.js`.

Scan the whole history (report file and commit only; neither tool was available when this was written, so these commands have not been run):

```bash
# gitleaks (v8.19+): values are redacted in the report
gitleaks git --redact --no-banner --report-format json --report-path /tmp/gitleaks-history.json .
jq -r '.[] | [.Commit[0:8], .File, .RuleID] | @tsv' /tmp/gitleaks-history.json | sort -u

# trufflehog
trufflehog git file://. --no-update --json \
  | jq -r '[.SourceMetadata.Data.Git.commit[0:8], .SourceMetadata.Data.Git.file, .DetectorName] | @tsv' | sort -u
```

Anything real that is found must be rotated at the provider; deleting it from the latest commit does not remove it from history.
