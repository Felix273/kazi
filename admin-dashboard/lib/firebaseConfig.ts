export type FirebaseWebConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
};

const STAGING_PROJECT_ID = "kazi-staging";

const REQUIRED = [
  ["apiKey", "NEXT_PUBLIC_FIREBASE_API_KEY"],
  ["authDomain", "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN"],
  ["projectId", "NEXT_PUBLIC_FIREBASE_PROJECT_ID"],
  ["storageBucket", "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET"],
  ["messagingSenderId", "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID"],
  ["appId", "NEXT_PUBLIC_FIREBASE_APP_ID"],
] as const;

// null unless NEXT_PUBLIC_KAZI_ENV=staging; then every value must come from the env (no production fallback).
export function stagingFirebaseConfig(
  env: Record<string, string | undefined>,
): FirebaseWebConfig | null {
  if (env.NEXT_PUBLIC_KAZI_ENV !== "staging") return null;

  const config: Record<string, string> = {};
  for (const [key, name] of REQUIRED) {
    const value = env[name];
    if (!value) throw new Error(`Staging build needs ${name} (see .env.staging.example).`);
    config[key] = value;
  }
  if (config.projectId !== STAGING_PROJECT_ID) {
    throw new Error(`Staging build must use project ${STAGING_PROJECT_ID}, got ${config.projectId}.`);
  }
  return config as FirebaseWebConfig;
}
