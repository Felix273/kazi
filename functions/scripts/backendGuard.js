'use strict';

// Refuses to let test tooling touch anything except the emulator or an allowlisted staging project.
const STAGING_ALLOWLIST = ['kazi-staging'];

function refuse(reason) {
  const error = new Error(`REFUSING TO RUN: ${reason}`);
  error.code = 'BACKEND_GUARD';
  return error;
}

/**
 * @returns {{mode: 'emulator' | 'staging', projectId: string}}
 * Emulator: FIRESTORE_EMULATOR_HOST is set, or the project id starts with "demo-".
 * Staging: STAGING=true, an explicit allowlisted GCLOUD_PROJECT, and no emulator host.
 */
function resolveTarget(env = process.env, { allowStaging = false, defaultProject = null } = {}) {
  const explicitProject = env.GCLOUD_PROJECT || null;
  const emulatorHost = env.FIRESTORE_EMULATOR_HOST || null;

  if (env.STAGING === 'true') {
    if (!allowStaging) throw refuse('this script is emulator-only; STAGING=true is not supported here.');
    if (!explicitProject) throw refuse('STAGING=true requires an explicit GCLOUD_PROJECT.');
    if (emulatorHost) throw refuse('STAGING=true cannot be combined with FIRESTORE_EMULATOR_HOST.');
    if (!STAGING_ALLOWLIST.includes(explicitProject)) {
      throw refuse(`project "${explicitProject}" is not on the staging allowlist (${STAGING_ALLOWLIST.join(', ')}).`);
    }
    return { mode: 'staging', projectId: explicitProject };
  }

  const projectId = explicitProject || defaultProject;
  if (emulatorHost) return { mode: 'emulator', projectId: projectId || 'demo-emulator' };
  if (projectId && projectId.startsWith('demo-')) return { mode: 'emulator', projectId };
  throw refuse(
    `project "${projectId || '(none)'}" is not a demo- project and FIRESTORE_EMULATOR_HOST is not set.`,
  );
}

function assertApplyAllowed(target, apply) {
  if (apply && target.mode !== 'emulator') {
    throw refuse('--apply is only allowed against the emulator; this target is staging (read-only dry run).');
  }
}

// Staging reads need a service-account key file, never a user's own credentials.
function assertServiceAccountKey(file) {
  const fs = require('node:fs');
  if (!file) {
    throw refuse('a staging dry run needs GOOGLE_APPLICATION_CREDENTIALS pointing at a read-only service-account key file.');
  }
  let key;
  try {
    key = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw refuse(`GOOGLE_APPLICATION_CREDENTIALS (${file}) is not a readable JSON key file.`);
  }
  if (key.type !== 'service_account') {
    throw refuse('GOOGLE_APPLICATION_CREDENTIALS must be a service-account key (type "service_account").');
  }
  return key.client_email;
}

const READ_PERMISSIONS = ['datastore.entities.get', 'datastore.entities.list'];
const WRITE_PERMISSIONS = ['datastore.entities.create', 'datastore.entities.update', 'datastore.entities.delete'];

async function testProjectPermissions(projectId, permissions) {
  const { GoogleAuth } = require('google-auth-library');
  const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
  const { token } = await client.getAccessToken();
  const response = await fetch(`https://cloudresourcemanager.googleapis.com/v1/projects/${projectId}:testIamPermissions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ permissions }),
  });
  if (!response.ok) throw new Error(`testIamPermissions failed with HTTP ${response.status}`);
  return (await response.json()).permissions || [];
}

// Fails closed: any write permission, missing read access, or a failed check refuses the run.
async function assertReadOnlyCredentials({ projectId, testPermissions = (permissions) => testProjectPermissions(projectId, permissions) }) {
  let granted;
  try {
    granted = await testPermissions([...READ_PERMISSIONS, ...WRITE_PERMISSIONS]);
  } catch (error) {
    throw refuse(`could not verify that the credentials are read-only (${error.message}).`);
  }
  const writable = WRITE_PERMISSIONS.filter((permission) => granted.includes(permission));
  if (writable.length > 0) {
    throw refuse(`the credentials can write to ${projectId} (${writable.join(', ')}). Use a service account with only roles/datastore.viewer.`);
  }
  if (!READ_PERMISSIONS.every((permission) => granted.includes(permission))) {
    throw refuse(`the credentials cannot read ${projectId} Firestore. Grant roles/datastore.viewer.`);
  }
}

module.exports = {
  resolveTarget,
  assertApplyAllowed,
  assertServiceAccountKey,
  assertReadOnlyCredentials,
  STAGING_ALLOWLIST,
};
