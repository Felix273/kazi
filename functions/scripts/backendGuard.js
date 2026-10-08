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

module.exports = { resolveTarget, STAGING_ALLOWLIST };
