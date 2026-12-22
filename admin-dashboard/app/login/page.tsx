"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  MultiFactorError,
  MultiFactorResolver,
  TotpMultiFactorGenerator,
  getMultiFactorResolver,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
} from "firebase/auth";
import { auth } from "@/lib/firebase";
import { explainAuthError } from "@/lib/authErrors";
import { useAuth } from "@/context/AuthContext";
import { ErrorNote, buttonClass, inputClass } from "@/components/ui";
import { CodeField } from "@/components/CodeField";

export default function LoginPage() {
  const router = useRouter();
  const { user } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Set once the password is right and the code is still needed.
  const [resolver, setResolver] = useState<MultiFactorResolver | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The shell checks for team access and the second step.
  useEffect(() => {
    if (user) router.replace("/");
  }, [user, router]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (failure) {
      setError(explainAuthError(failure));
    } finally {
      setBusy(false);
    }
  };

  const signIn = async () => {
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (failure) {
      if ((failure as { code?: string }).code !== "auth/multi-factor-auth-required") throw failure;
      setResolver(getMultiFactorResolver(auth, failure as MultiFactorError));
      setPassword("");
    }
  };

  const enterCode = async () => {
    const app = resolver!.hints.find((hint) => hint.factorId === TotpMultiFactorGenerator.FACTOR_ID);
    if (!app) throw new Error("No authenticator app is set up.");
    try {
      await resolver!.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(app.uid, code));
    } finally {
      setCode("");
    }
  };

  const resetPassword = () => {
    if (!email.trim()) return setError("Enter your email first.");
    run(async () => {
      try {
        await sendPasswordResetEmail(auth, email.trim());
      } catch (failure) {
        // Do not reveal whether an account exists.
        if ((failure as { code?: string }).code !== "auth/user-not-found") throw failure;
      }
      setNotice("If that account exists, a reset link is on its way.");
    });
  };

  if (resolver) {
    return (
      <div className="min-h-screen grid place-items-center p-6">
        <form
          className="w-full max-w-sm bg-white rounded-xl p-7 space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            run(enterCode);
          }}
        >
          <div>
            <h1 className="text-xl font-bold">Enter your code</h1>
            <p className="text-sm text-slate-600 mt-1">Open your authenticator app and find the Kazi code.</p>
          </div>
          {error && <ErrorNote>{error}</ErrorNote>}
          <CodeField value={code} onChange={setCode} />
          <button className={`${buttonClass("primary")} w-full justify-center`} disabled={busy}>
            {busy ? "Checking…" : "Sign in"}
          </button>
          <p className="text-sm text-slate-600">
            Lost your phone? Ask a teammate to reset your two-step sign-in on the Team page.
          </p>
          <button
            type="button"
            className="text-sm text-emerald-800 hover:underline"
            onClick={() => {
              setResolver(null);
              setCode("");
              setError(null);
            }}
          >
            Start again
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen grid place-items-center p-6">
      <form
        className="w-full max-w-sm bg-white rounded-xl p-7 space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          run(signIn);
        }}
      >
        <div>
          <h1 className="text-xl font-bold">Kazi back office</h1>
          <p className="text-sm text-slate-600 mt-1">Sign in with your team account.</p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {notice && (
          <p role="status" className="text-sm text-slate-700">
            {notice}
          </p>
        )}
        <label className="block text-sm font-medium text-slate-800">
          Email
          <input
            type="email"
            required
            autoComplete="username"
            className={`${inputClass} mt-1`}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="block text-sm font-medium text-slate-800">
          Password
          <input
            type="password"
            required
            autoComplete="current-password"
            className={`${inputClass} mt-1`}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button className={`${buttonClass("primary")} w-full justify-center`} disabled={busy}>
          {busy ? "Please wait…" : "Sign in"}
        </button>
        <button type="button" className="text-sm text-emerald-800 hover:underline" onClick={resetPassword} disabled={busy}>
          Forgot your password?
        </button>
      </form>
    </div>
  );
}
