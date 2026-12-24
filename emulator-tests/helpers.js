import assert from 'node:assert/strict';

export const PROJECT = 'demo-kazi';

/** What a team member's session holds after two-step sign-in. */
export const ADMIN = { admin: true, firebase: { sign_in_second_factor: 'totp' } };

const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Calls a function in the region the app uses. */
export async function call(name, uid, data, claims = {}) {
  const headers = { 'content-type': 'application/json' };
  if (uid) {
    // The emulator accepts unsigned tokens.
    const token = {
      sub: uid,
      user_id: uid,
      iss: `https://securetoken.google.com/${PROJECT}`,
      aud: PROJECT,
      iat: 1,
      exp: 9999999999,
      ...claims,
    };
    headers.authorization = `Bearer ${base64({ alg: 'none' })}.${base64(token)}.`;
  }
  const response = await fetch(`http://127.0.0.1:5002/${PROJECT}/africa-south1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error.message);
  return body.result;
}

/** Runs a scheduled function now. */
export async function runSchedule(name) {
  const response = await fetch(`http://127.0.0.1:5002/functions/projects/${PROJECT}/triggers/europe-west1-${name}-0`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.ok(response.ok, await response.text());
}

/** Waits for a background function, up to 20 seconds. */
export async function eventually(check, message) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(message);
}
