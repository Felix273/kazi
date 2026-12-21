#!/bin/bash
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"
export KAZI_EMULATOR_HOST="${KAZI_EMULATOR_HOST:-127.0.0.1}"
if command -v adb >/dev/null 2>&1; then
	adb reverse tcp:9099 tcp:9099
	adb reverse tcp:5002 tcp:5002
	adb reverse tcp:8181 tcp:8181
fi
printf 'Emulator host for physical devices: %s\n' "$KAZI_EMULATOR_HOST"
exec "$HOME/.nvm/versions/node/v20.20.2/bin/firebase" emulators:start --only auth,firestore,functions --project kazi-e81ea