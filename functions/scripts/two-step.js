'use strict';

// Two-step sign-in for the back office. Run it on your computer:
//   node scripts/two-step.js enable              Lets accounts use an authenticator app
//   node scripts/two-step.js reset you@mail.com  Forgets a lost phone, when no teammate can

const admin = require('firebase-admin');

async function main() {
  const [command, email] = process.argv.slice(2);
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) throw new Error('Set GOOGLE_CLOUD_PROJECT first.');
  if (command !== 'enable' && !(command === 'reset' && email)) {
    throw new Error('Use "enable", or "reset" followed by an email address.');
  }
  admin.initializeApp({ projectId: project });
  const auth = admin.auth();

  if (command === 'reset') {
    const { uid } = await auth.getUserByEmail(email);
    await auth.updateUser(uid, { multiFactor: { enrolledFactors: null } });
    await auth.revokeRefreshTokens(uid);
    console.log(`Done. ${email} sets up a new phone at the next sign-in.`);
    return;
  }

  const manager = auth.projectConfigManager();
  // Leaves SMS settings alone. Nobody is asked for a code until they set one up.
  await manager.updateProjectConfig({
    multiFactorConfig: {
      // Also accepts the codes just before and after, for phones with a wrong clock.
      providerConfigs: [{ state: 'ENABLED', totpProviderConfig: { adjacentIntervals: 1 } }],
    },
  });
  const saved = (await manager.getProjectConfig()).multiFactorConfig?.providerConfigs;
  if (!saved?.some((item) => item.state === 'ENABLED' && item.totpProviderConfig)) {
    throw new Error('Google did not save the setting. Upgrade to Identity Platform first.');
  }
  console.log(`${project}: authenticator apps are now allowed.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
