# Kazi

Kazi is a Flutter and Firebase marketplace that connects nearby employers with job seekers. Employers can publish jobs, review applicants, hire through M-Pesa escrow, monitor work check-in/check-out, chat, and rate workers. Job seekers can discover nearby work, apply, manage active jobs, receive payment into a wallet, request M-Pesa withdrawals, chat, submit disputes, and complete identity verification.

## Implemented application flow

### Authentication and profiles

- Email/password registration and login
- Firebase phone authentication with OTP
- Role-specific onboarding for employers and job seekers
- Firebase Auth-backed session restoration
- Profile editing, profile image upload, skills, location, availability, and notification preferences
- Private identity-verification submission with a pending-review state

### Job marketplace

- Employer job publishing with salary, fees, requirements, dates, urgency, and map location
- Nearby-job discovery using the job seeker's current location and saved search radius
- Category and distance filtering
- Transaction-safe applications with deterministic IDs to prevent duplicates
- Employer applicant review, decline, chat, and hire actions
- Stable one-chat-per-job-and-worker conversations

### Work and payments

- M-Pesa STK Push hiring/escrow flow through Cloud Functions
- Mock payment mode for local development
- GPS-validated work check-in and check-out
- Server-authoritative completion and worker-wallet credit
- Refunds to the employer's Kazi wallet when a job is cancelled, the worker withdraws before check-in, or a dispute is decided that way
- M-Pesa B2C withdrawals for workers and employers, with an alert to staff when Safaricom does not answer
- Job boosts with Basic, Standard, and Premium tiers
- Idempotent callback processing to reduce duplicate credits or repeated hiring

### Trust and communication

- Foreground and background push notifications
- User-controlled notification preferences
- New-job proximity notifications
- Chat-message notifications
- Post-job ratings with server-maintained averages
- Dispute creation, evidence upload, admin alerts, and server-side dispute resolution

## Project structure

```text
lib/
  models/       Firestore data models
  providers/    Riverpod language and theme state
  screens/      Authentication, employer, job-seeker, and shared UI
  services/     Firebase, jobs, payments, chat, profile, ratings, and location
  constants/    App-wide constants
functions/      Firebase Cloud Functions and M-Pesa integration
admin-dashboard/  Back office website for the Kazi team
emulator-tests/   Workflow tests and sample data for the emulators
firestore.rules
firestore.indexes.json
storage.rules
firebase.json
```

## Requirements

- Flutter with Dart 3.10.8 or later
- Android SDK and Java 17
- Node.js 22 for Firebase Functions
- Firebase CLI
- A Firebase project with Authentication, Firestore, Storage, Functions, Messaging, Analytics, and Crashlytics enabled
- A Google Maps API key for Android
- Safaricom Daraja credentials for real M-Pesa payments

## Run the Flutter app

The project root is the directory that directly contains `pubspec.yaml`, `lib/`, `android/`, and `test/`. Before running Flutter commands, verify it with:

```bash
pwd
test -f pubspec.yaml && echo "Correct Kazi project root"
```

Do not run Flutter commands from the parent extraction directory. Flutter may walk upward and use an unrelated `pubspec.yaml`, causing hundreds of false missing-package errors.

From the verified project root:

```bash
flutter pub get
```

Create the local Android configuration if it is missing:

```bash
cp android/local.properties.example android/local.properties
```

Then update the Flutter SDK, Android SDK, and Maps values in `android/local.properties`:

```properties
sdk.dir=/home/your-user/Android/Sdk
flutter.sdk=/home/your-user/flutter
MAPS_API_KEY=YOUR_ANDROID_MAPS_API_KEY
```

Run the app. The support WhatsApp number is supplied as digits without `+`:

```bash
flutter run --dart-define=SUPPORT_WHATSAPP=2547XXXXXXXX
```

This talks to the live project, and a red strip at the top of debug builds says so. To use a local backend with its own data instead, keep `scripts/run_emulators.sh` running in one terminal (needs Java 21) and start the app in another. The strip is then green:

```bash
flutter run --dart-define=KAZI_USE_FIREBASE_EMULATORS=true
```

For a separate test project in the cloud, see [`DEPLOY_STAGING.md`](DEPLOY_STAGING.md).

Before your first commit, switch on the check that refuses to commit keys and environment files:

```bash
git config core.hooksPath .githooks
```

The Android Firebase configuration is registered for package `com.kazi.app`. Configure every additional platform before running it there. For iOS, for example, add the correct `GoogleService-Info.plist` or run your normal FlutterFire configuration workflow.

## Configure Firebase Functions

Install backend dependencies:

```bash
npm --prefix functions install
```

Copy the settings template to the file used by your Firebase project:

```bash
cp functions/.env.example functions/.env.kazi-e81ea
```

`MPESA_MOCK=true` completes supported payment flows without contacting Daraja. It must be disabled before production deployment. When it is not `true`, `mockHireApplicant` rejects every request.

Passwords and keys go in Google Secret Manager. Each command asks for the value without showing it. All five must exist before the first deploy, even in demo mode, so enter `unused` for any you do not have yet:

```bash
firebase functions:secrets:set SMTP_PASSWORD
firebase functions:secrets:set MPESA_CONSUMER_KEY
firebase functions:secrets:set MPESA_CONSUMER_SECRET
firebase functions:secrets:set MPESA_PASSKEY
firebase functions:secrets:set MPESA_B2C_SECURITY_CREDENTIAL
```

- After changing one, deploy the functions again.
- If one of these names is also in `functions/.env.<project>`, the deploy fails. Remove it there.
- For the emulators, put `NAME=value` lines in `functions/.secret.local`, which Git ignores.

The callback URLs must be publicly reachable HTTPS endpoints for the deployed Cloud Functions in region `africa-south1`. The functions add a one-time secret to each URL and reject callbacks without it, so set the plain URLs only.

## Deploy Firebase resources

Select the correct Firebase project, then deploy the rules, indexes, Storage rules, and Functions:

```bash
firebase use kazi-e81ea
firebase deploy --only firestore:rules,firestore:indexes,storage,functions
```

The Storage rules look up chats in Firestore, so the first deploy asks to grant Storage an extra role. Answer yes, or chat photos will be refused.

The functions, the Firestore rules and the app must be upgraded together. Older app versions cannot post jobs or show chat names under the current rules, and the current app cannot post jobs under older rules because it stores the exact job location in `jobLocations`. If people already use an older version, prepare transitional rules that accept both before releasing.

If existing jobs still contain `employerPhone`, remove it after the upgrade. The script only counts the affected jobs unless you pass `--apply`:

```bash
cd functions
gcloud auth application-default login
GOOGLE_CLOUD_PROJECT=kazi-e81ea node scripts/remove-job-phones.js
GOOGLE_CLOUD_PROJECT=kazi-e81ea node scripts/remove-job-phones.js --apply
```

For local backend development:

```bash
scripts/run_emulators.sh
```

## Back office

`admin-dashboard/` is the website the Kazi team uses to check IDs, settle disputes, payments and withdrawals, suspend accounts, cancel jobs, message users, set category rates and see the finances.

- **It never sends M-Pesa money.** Refunds are added to the person's Kazi wallet straight away, and they withdraw from there.
- **Every change goes through a Cloud Function** that checks for the `admin: true` claim and records who did it and why in `adminAudit`. Nobody can edit that history from the app or the website.
- **Everyone on the team can do everything.** Add and remove people on the Team page. The first admin is set up by hand, as described in `TESTING_CHECKLIST.md`.
- **Sign-in takes a password and a code from an authenticator app.** The functions and the Firestore and Storage rules refuse admins without both, so it cannot be skipped.

Deploy the functions, rules and indexes before using it. Set up two-step sign-in too, or nobody can get in. To run it against the live project:

```bash
npm --prefix admin-dashboard install
npm --prefix admin-dashboard run dev
```

To try it with made-up data and no real project, keep the first command running (needs Java 21) and use a second terminal for the other:

```bash
npm --prefix emulator-tests run demo
NEXT_PUBLIC_USE_EMULATORS=true NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-kazi npm --prefix admin-dashboard run dev
```

Then sign in as `admin@example.com` with the password `kazi-demo-1`, and scan the code with any authenticator app.

`npm --prefix admin-dashboard run build` writes the finished website to `admin-dashboard/out`, ready for any static host. It is not part of the Firebase Hosting setup in `firebase.json`, which serves the Flutter web app.

### Two-step sign-in

It needs Firebase Authentication with Identity Platform. Google's price list has the first 50,000 monthly users free, and authenticator codes send no SMS. Check the [current prices](https://cloud.google.com/identity-platform/pricing) first.

1. In the Firebase console, open Authentication and upgrade to Identity Platform.
2. Allow authenticator apps, once per project:

   ```bash
   cd functions
   gcloud auth application-default login
   GOOGLE_CLOUD_PROJECT=kazi-e81ea node scripts/two-step.js enable
   ```

3. Deploy the functions and rules, then sign in to the back office. It walks each person through confirming their email and scanning a code.

- **Set it up straight away.** Until someone does, their password alone is enough to set up a phone. The Team page shows who has not.
- **Use a separate account for the back office.** The Kazi app does not ask for authenticator codes, so password sign-in stops working there for an account that has one.
- **Lost phone:** a teammate resets it on the Team page. If there is no teammate, run `node scripts/two-step.js reset you@example.com` the same way as above. Keep at least two people on the team.

## Validation commands

Run these on a machine with Flutter installed:

```bash
flutter analyze
flutter test
flutter build apk --debug
npm --prefix functions run lint
npm --prefix functions test
npm --prefix admin-dashboard install
npm --prefix admin-dashboard run build
npm --prefix emulator-tests install
npm --prefix emulator-tests test
```

`emulator-tests` runs the main workflows against the real rules and functions in the Firebase emulators. It needs Java 21 and never contacts a real project. The queries there copy the ones in `lib/`, so change both together.

## Production checklist

Before release:

1. Replace mock M-Pesa mode with valid Daraja credentials and verified callback URLs.
2. Add a restricted Google Maps API key.
3. Configure Firebase for every target platform.
4. Create a production Android signing key; the current release build still uses debug signing.
5. Set the support WhatsApp number through `--dart-define` or your release build configuration.
6. Assign the Firebase custom claim `admin: true` only to trusted administrators responsible for disputes and identity reviews, and set up two-step sign-in for each of them.
7. Test Firestore and Storage rules in the Firebase Emulator Suite.
8. Run end-to-end tests for duplicate callbacks, failed STK requests, failed B2C payouts, offline operation, denied location permission, and notification delivery.
