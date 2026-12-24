# A separate test project (staging)

Staging is a second Firebase project, `kazi-staging`, where you can deploy and test without touching the live one, `kazi-e81ea`. This is optional: the emulators cover most testing.

None of these steps has been run yet, because the project does not exist. Run everything from the folder that contains `pubspec.yaml`, and always pass `--project kazi-staging`.

## 1. Create the project

1. In the Firebase console, create `kazi-staging` on the Blaze plan. If that ID is taken, use another and replace it in `.firebaserc`, `lib/firebase_options_staging.dart`, `admin-dashboard/lib/firebaseConfig.ts` and the commands below.
2. Create the Firestore database and Storage bucket. Turn on Email/Password, Phone and Google sign-in, as in the live project.
3. Add an Android app with the package `com.kazi.app` and your debug SHA-1, and a web app for the back office.

## 2. Settings and keys

```bash
cp functions/.env.example functions/.env.kazi-staging
```

In the copy, replace `kazi-e81ea` with `kazi-staging` in the three callback URLs. Keep `MPESA_ENV=sandbox`: never use production M-Pesa here.

Then store the five secrets as described in the README, adding `--project kazi-staging` to each command.

## 3. Deploy

```bash
firebase deploy --only functions,firestore,storage --project kazi-staging
```

The first deploy can fail while Google sets up permissions. Wait a few minutes and run it again.

Check that Safaricom can reach it. The answer must be 403 and contain `"ResultDesc":"Forbidden"`:

```bash
curl -i -X POST https://africa-south1-kazi-staging.cloudfunctions.net/mpesaCallback \
  -H 'Content-Type: application/json' -d '{}'
```

## 4. Run the app against staging

1. Copy the API key, app ID and sender ID of the staging Android app into `lib/firebase_options_staging.dart`.
2. Android also reads `android/app/google-services.json` before the app starts, and the two must match. Save your current file, put the staging one in its place, and put yours back afterwards. Do not commit the swap.

```bash
cp android/app/google-services.json /tmp/kazi-google-services.json
cp ~/Downloads/google-services.json android/app/google-services.json
flutter run --dart-define=KAZI_FIREBASE_ENV=staging
cp /tmp/kazi-google-services.json android/app/google-services.json
```

The strip at the top must say `REAL BACKEND · kazi-staging`. If the settings are missing, the app does not fall back to the live project.

## 5. Run the back office against staging

```bash
cp admin-dashboard/.env.staging.example admin-dashboard/.env.staging
npm --prefix admin-dashboard run dev:staging
```

Fill in the web app's values first. A missing value stops the build instead of using the live project. Two-step sign-in has to be switched on for this project too: follow the README with `GOOGLE_CLOUD_PROJECT=kazi-staging`.

## 6. Test

Work through `TESTING_CHECKLIST.md`, using `kazi-staging` wherever it says `kazi-e81ea`.
