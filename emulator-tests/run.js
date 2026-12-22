// Starts the emulators with demo settings, then runs the workflow tests. With
// "demo" it fills them with made-up data and keeps running instead.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const firebase = createRequire(import.meta.url).resolve('firebase-tools/lib/bin/firebase.js');
const root = fileURLToPath(new URL('..', import.meta.url));

// The tests run one file at a time, because they share the emulators.
const script =
  process.argv[2] === 'demo'
    ? 'node emulator-tests/demo.js && node -e "setInterval(() => {}, 1e6)"'
    : 'node --test --test-concurrency=1 --test-reporter=spec emulator-tests/workflows.test.js emulator-tests/backoffice.test.js';

const { status } = spawnSync(
  process.execPath,
  [
    firebase,
    'emulators:exec',
    // A "demo-" project can never reach a real Firebase project.
    '--project=demo-kazi',
    '--only=auth,functions,firestore,storage',
    script,
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      MPESA_MOCK: 'true',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '2525',
      SMTP_SECURE: 'false',
      SMTP_USER: 'test',
      SMTP_PASSWORD: 'test',
    },
  },
);
process.exitCode = status ?? 1;
