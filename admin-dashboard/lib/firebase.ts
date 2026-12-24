import { initializeApp, getApps, getApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions } from "firebase/functions";
import { stagingFirebaseConfig } from "./firebaseConfig";

// Spelled out one by one, because Next.js replaces each name while building.
const staging = stagingFirebaseConfig({
  NEXT_PUBLIC_KAZI_ENV: process.env.NEXT_PUBLIC_KAZI_ENV,
  NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
});

const firebaseConfig = staging ?? {
  apiKey:
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    "AIzaSyB8Va3JKEVQ20syZCP3n_onge6wmp33EhY",
  authDomain:
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
    "kazi-e81ea.firebaseapp.com",
  projectId:
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "kazi-e81ea",
  storageBucket:
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
    "kazi-e81ea.firebasestorage.app",
  messagingSenderId:
    process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "640570782099",
  appId:
    process.env.NEXT_PUBLIC_FIREBASE_APP_ID ||
    "1:640570782099:web:ef62e9ce6cbb0b5fe43866",
};

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, "africa-south1");

// For trying the back office on made-up data. See the README.
export const usesEmulators = process.env.NEXT_PUBLIC_USE_EMULATORS === "true";
const globals = globalThis as { kaziEmulatorsConnected?: boolean };
if (usesEmulators && !globals.kaziEmulatorsConnected) {
  globals.kaziEmulatorsConnected = true;
  // Not the emulator itself, but the two-step sign-in in front of it.
  connectAuthEmulator(auth, "http://127.0.0.1:9098", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8181);
  connectFunctionsEmulator(functions, "127.0.0.1", 5002);
}

export default app;
