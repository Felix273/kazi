# Kazi pre-launch test checklist

Work through the parts in order. Stop at the first failure and note the step number, what you saw and the time, so it can be matched to the logs (`firebase functions:log`).

You need two Android phones (one employer, one worker), two Kazi accounts, and a job salary of **KES 100**. With that salary the employer pays KES 110 and the worker earns KES 95.

## Part 1: Set up

- [ ] Create new M-Pesa keys in the Daraja portal and delete the old app there. The old keys were public in this repository and stay in its Git history.
- [ ] The Firebase project is on the Blaze plan (Cloud Functions need it).
- [ ] Node.js 22 is installed (`node -v`), and `npm --prefix functions install` finishes without errors.
- [ ] `functions/.env.kazi-e81ea` exists, copied from `functions/.env.example`, with `MPESA_MOCK=true` and your email address in `SMTP_USER`. It must not contain any passwords or keys.
- [ ] `functions/.secret.local` holds your new M-Pesa keys for testing on your computer, one `NAME=value` per line. Git ignores it. The names are in `functions/.env.example`.
- [ ] Safaricom accepts the keys: `node functions/scripts/check-mpesa.js functions/.env.kazi-e81ea functions/.secret.local`. It never prints them and moves no money.
- [ ] The same keys, and a Gmail app password as `SMTP_PASSWORD`, are in Google Secret Manager: run the five commands under "Configure Firebase Functions" in the README. Without the email password no sign-in codes are sent.
- [ ] `git config core.hooksPath .githooks` has been run once, so keys cannot be committed by mistake.
- [ ] `android/local.properties` has your `MAPS_API_KEY`.
- [ ] Automated tests pass: `npm --prefix functions test`, `flutter test`, and `npm --prefix emulator-tests install` followed by `npm --prefix emulator-tests test` (needs Java 21).
- [ ] Deploy: `firebase deploy --only functions,firestore,storage`. The first deploy can fail while Google sets up permissions. If so, wait a few minutes and run it again. If it asks to grant Storage a role for reading Firestore, answer yes: chat photos need it.
- [ ] Give your admin account access, then sign out and back in. This replaces any other custom claims on the account:

  ```bash
  cd functions
  gcloud auth application-default login
  ADMIN_EMAIL=you@example.com GOOGLE_CLOUD_PROJECT=kazi-e81ea node -e "
  const admin = require('firebase-admin');
  admin.initializeApp({ projectId: process.env.GOOGLE_CLOUD_PROJECT });
  admin.auth().getUserByEmail(process.env.ADMIN_EMAIL)
    .then((user) => admin.auth().setCustomUserClaims(user.uid, { admin: true }))
    .then(() => console.log('Done'));"
  ```

- [ ] Two-step sign-in is switched on: follow "Two-step sign-in" in the README. Without it, nobody can open the back office. Use an account you do not use in the app.
- [ ] Sign in to the back office and set up your phone. Sign out and in again: it asks for the code.
- [ ] Install a **release** build of this version on both phones: `flutter run --release`. Debug builds show a strip naming the project they use; release builds do not.

## Part 2: Full job in demo mode (no real money)

`MPESA_MOCK=true`

| # | Do this | Expect |
|---|---|---|
| 2.1 | Employer: post a job without placing a pin | Refused: "Pin the exact job location on the map." |
| 2.2 | Open the map and confirm without moving it | Refused: "Move the map to the exact place first." |
| 2.3 | Pin the place where you are standing and post | Job is posted |
| 2.4 | Worker: find the job | Neighborhood is shown, but no pin or phone number |
| 2.5 | Worker: apply | Employer sees the application |
| 2.6 | Employer: tap Hire | Shows KES 110 and the employer's own M-Pesa number |
| 2.7 | Tap "Pay and hire" | "Demo hire complete", worker is notified |
| 2.8 | Both: open the chat | Correct name and photo, messages arrive |
| 2.9 | Employer: move the pin more than 1 km away. Worker: open check-in | Map shows the new pin and check-in is not allowed |
| 2.10 | Employer: move the pin back. Worker: reopen check-in and check in | Check-in succeeds |
| 2.11 | Employer: try to move the pin again | Refused, because the worker has checked in |
| 2.12 | Worker: check out | Wallet shows KES 95 |
| 2.13 | Worker: withdraw KES 50 | Wallet shows KES 45 |
| 2.14 | Both: leave a rating | Ratings appear on the profiles |
| 2.15 | Both: sign out, then sign in with email | The code arrives by email and signs you in |
| 2.16 | Both: send a photo in the chat and open the chat list | The photo shows on both phones and the chat is listed |
| 2.17 | Worker: change the notification settings, leave the page and come back | The changes are kept |
| 2.18 | Worker: submit an ID. Admin: approve it in the dashboard | The worker's profile shows "Verified" |
| 2.19 | Admin: open the back office's Payments and Neighbourhoods pages | The payment is there, marked "Demo". Finance leaves demo payments out, except in the wallet total |
| 2.20 | New job with two applicants: hire one, then that worker taps "Withdraw" on My applications | The job is open again, the other applicant is back to "Pending", and the employer's wallet shows KES 110 |
| 2.21 | Employer: hire the other applicant, then tap "Cancel job" | The job is cancelled, the wallet shows KES 220 and the worker is notified |
| 2.22 | Employer: try to delete the account | Refused, because there is money in the wallet |
| 2.23 | Employer: withdraw everything, then delete the account | Deleted. Signing in again no longer works |

## Part 3: M-Pesa sandbox

Set `MPESA_MOCK=false`, keep `MPESA_ENV=sandbox`, and deploy the functions again. Use **new jobs**: a job hired in demo mode cannot be paid out now.

Follow the test credentials page in the Daraja portal for shortcodes and test phone numbers. Keep amounts small, and check there whether sandbox prompts take real money.

First check that Safaricom can reach your callback:

```bash
curl -i -X POST https://africa-south1-kazi-e81ea.cloudfunctions.net/mpesaCallback \
  -H 'Content-Type: application/json' -d '{}'
```

- [ ] 3.0 The answer is 403 **and** contains `"ResultDesc":"Forbidden"`. That is Kazi refusing a fake callback. A 403 web page from Google instead means the function is not public, and no payment will ever be confirmed.

| # | Do this | Expect |
|---|---|---|
| 3.1 | Hire and enter the PIN | "Check your phone", then hired. In Firestore `transactions`, the payment is `escrowed` |
| 3.2 | Look at that payment a minute later | `mpesaReceiptNumber` is filled in. **If it stays empty, callbacks are not arriving**, even though the hire worked |
| 3.3 | New job: hire, then cancel the prompt | "The M-Pesa payment was not completed", and the job is open again |
| 3.4 | New job: hire and ignore the prompt | Not hired. Reopen the applicants page after a few minutes and the job is open again |
| 3.5 | New job: hire, close the app, then enter the PIN | Reopen the applicants page: the worker is hired, and was charged for once only |
| 3.6 | Finish job 3.1 (check in, check out) | Wallet goes up by exactly KES 95, once |
| 3.7 | Withdraw KES 50 to the portal's test number | The withdrawal goes from `processing` to `completed` |
| 3.8 | Withdraw more than the balance | Refused, balance unchanged |
| 3.9 | Buy a Basic boost (KES 50) | The job is boosted only after payment |
| 3.10 | New job: hire, pay, then cancel it before check-in | The employer's wallet goes up by exactly KES 110, once, and can be withdrawn |

## Part 4: Disputes and admin

- [ ] 4.1 Tap "Report a problem" on a hired job and file a dispute. The payment becomes `frozen`, and the worker cannot be paid by checking out.
- [ ] 4.2 In the back office, open the dispute and decide "Pay the worker". The worker is paid once and both people see the explanation.
- [ ] 4.3 Dispute another job and decide "Refund the employer". The full amount is in the employer's Kazi wallet straight away.
- [ ] 4.4 Submit an identity document as a worker. Reject it with a reason, submit again, then approve it.
- [ ] 4.5 Sign in to the back office with a normal account: it shows "No back office access" and no data.
- [ ] 4.6 Add a second person on the Team page. They must set up their phone before they see any data. Reset their two-step sign-in: they are signed out and must set it up again.
- [ ] 4.7 Suspend a test account. It cannot withdraw or sign in again. Lift the suspension and it can.
- [ ] 4.8 Send a message to one person. The phone shows a notification.
- [ ] 4.9 Cancel an open job. It disappears from the worker's app.
- [ ] 4.10 Change a category rate, reopen the app and start a job in that category. The suggested pay changes.
- [ ] 4.11 Staff history lists every step above with your email and reason.

## Part 5: When things go wrong

- [ ] 5.1 Turn off the worker's location: check-in explains the problem and does not crash.
- [ ] 5.2 Turn off the employer's internet while waiting for payment, then turn it on: the hire still completes.
- [ ] 5.3 Sign out: jobs, profiles and wallets are no longer visible.
- [ ] 5.4 With the app closed, new jobs nearby and chat messages still notify the phone.

## Part 6: Before switching to real money

- [ ] Every step above passes.
- [ ] Delete all test data in Firestore, **especially `wallets`**. Demo and sandbox balances could otherwise be withdrawn as real money.
- [ ] Set `MPESA_MOCK=false`, `MPESA_ENV=production` and your production shortcodes, store the production keys in Secret Manager, then deploy the functions.
- [ ] Repeat 3.0 to 3.3, 3.6 and 3.7 with real money, using KES 100.
- [ ] Compare the receipts in Firestore with your M-Pesa statement.
- [ ] Create a release signing key. The release build still uses debug signing.
- [ ] Restrict the Google Maps key to the Kazi app.
- [ ] The privacy policy covers phone numbers, identity documents and exact job locations.
- [ ] Decide who opens the back office Overview every day. Disputes, payment reviews and stuck withdrawals all wait there for a person.
- [ ] Everyone on the back office Team page belongs there, shows two-step sign-in "On", and has a strong password used nowhere else. At least two people are on it.
