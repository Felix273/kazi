#!/bin/sh
# Starts the local backend for a debug build of the app, with its own empty data.
# Payments are demo payments unless functions/.env.kazi-e81ea sets MPESA_MOCK=false.
# Then run the app with:
#   flutter run --dart-define=KAZI_USE_FIREBASE_EMULATORS=true
# Needs the Firebase CLI and Java 21.
set -e
cd "$(dirname "$0")/.."

# Lets a phone connected by USB reach the emulators on this computer.
if command -v adb >/dev/null 2>&1; then
  for port in 9099 5002 8181 9199; do
    adb reverse "tcp:$port" "tcp:$port" || echo "No phone connected, skipping port $port."
  done
fi

export MPESA_MOCK=true
# The app looks for the project in android/app/google-services.json.
exec firebase emulators:start --only auth,firestore,functions,storage --project kazi-e81ea
