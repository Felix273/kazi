"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { sendPasswordResetEmail, signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { ErrorNote, buttonClass, inputClass } from "@/components/ui";

function explain(code: string | undefined) {
  switch (code) {
    case "auth/user-disabled":
      return "This account is suspended.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes and try again.";
    case "auth/network-request-failed":
      return "Could not connect. Check your internet connection.";
    case "auth/invalid-email":
      return "Enter a full email address.";
    default:
      return "The email or password is wrong.";
  }
}

export default function LoginPage() {
  const router = useRouter();
  const { user } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The shell checks for team access once the person is signed in.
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
      setError(explain((failure as { code?: string }).code));
    } finally {
      setBusy(false);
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

  return (
    <div className="min-h-screen grid place-items-center p-6">
      <form
        className="w-full max-w-sm bg-white rounded-xl p-7 space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => signInWithEmailAndPassword(auth, email.trim(), password));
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
