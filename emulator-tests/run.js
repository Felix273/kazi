// Starts the emulators with demo settings, then runs the workflow tests.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const firebase = createRequire(import.meta.url).resolve('firebase-tools/lib/bin/firebase.js');
const root = fileURLToPath(new URL('..', import.meta.url));

const { status } = spawnSync(
  process.execPath,
  [
    firebase,
    'emulators:exec',
    // A "demo-" project can never reach a real Firebase project.
    '--project=demo-kazi',
    '--only=functions,firestore,storage',
    'node --test --test-reporter=spec emulator-tests/workflows.test.js',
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
