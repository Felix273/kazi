"use client";

import React, { useEffect, useState } from "react";
import {
  TotpMultiFactorGenerator,
  TotpSecret,
  User,
  multiFactor,
  sendEmailVerification,
  signOut,
} from "firebase/auth";
import QRCode from "qrcode";
import { auth } from "@/lib/firebase";
import { explainAuthError } from "@/lib/authErrors";
import { ErrorNote, buttonClass } from "@/components/ui";
import { CodeField } from "@/components/CodeField";

/** Shown to a team member until this session has a second step. */
export function TwoStepSetup({ user }: { user: User }) {
  const [verified, setVerified] = useState(user.emailVerified);
  const [secret, setSecret] = useState<TotpSecret | null>(null);
  const [picture, setPicture] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const start = async () => {
    const created = await TotpMultiFactorGenerator.generateSecret(await multiFactor(user).getSession());
    // Drawn in this browser, so the key is not sent anywhere.
    setPicture(
      await QRCode.toDataURL(created.generateQrCodeUrl(encodeURIComponent(user.email || user.uid), "Kazi"), {
        width: 200,
        margin: 1,
      })
    );
    setSecret(created);
  };
  const finish = async () => {
    try {
      await multiFactor(user).enroll(
        TotpMultiFactorGenerator.assertionForEnrollment(secret!, code),
        "Authenticator app"
      );
    } finally {
      setCode("");
    }
  };

  // Coming back from the email link in another tab.
  useEffect(() => {
    if (verified) return;
    const check = () => user.reload().then(() => setVerified(user.emailVerified), () => {});
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [user, verified]);

  return (
    <main className="min-h-screen grid place-items-center p-6 bg-slate-950">
      <div className="w-full max-w-md bg-white rounded-xl p-7 space-y-5">
        <div>
          <h1 className="text-xl font-bold">Set up two-step sign-in</h1>
          <p className="text-sm text-slate-700 mt-1">
            The back office controls payments, so everyone on the team also signs in with a code from their phone.
          </p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {notice && (
          <p role="status" className="text-sm text-slate-800">
            {notice}
          </p>
        )}

        {!verified ? (
          <div className="space-y-4">
            <p className="text-sm">
              First confirm that <strong>{user.email}</strong> is yours. Open the link we email you, then come back here.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className={buttonClass("primary")}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await sendEmailVerification(user);
                    setNotice("Email sent. Check your spam folder too.");
                  })
                }
              >
                Email me a link
              </button>
              <button
                className={buttonClass()}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await user.reload();
                    setVerified(user.emailVerified);
                    if (!user.emailVerified) setNotice("Your email is not confirmed yet.");
                  })
                }
              >
                I opened the link
              </button>
            </div>
          </div>
        ) : !secret ? (
          <div className="space-y-4">
            <p className="text-sm">
              Install an authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator.
            </p>
            <button className={buttonClass("primary")} disabled={busy} onClick={() => run(start)}>
              {busy ? "Please wait…" : "Continue"}
            </button>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              run(finish);
            }}
          >
            <p className="text-sm">In the app, add an account and scan this code. Then enter the 6 digits it shows.</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={picture} alt="QR code for your authenticator app" width={200} height={200} className="mx-auto" />
            <details className="text-sm">
              <summary className="cursor-pointer text-emerald-800">Cannot scan it?</summary>
              <p className="mt-2">Enter this key in the app instead. Do not share it with anyone.</p>
              <p className="mt-1 font-mono break-all" data-testid="key">
                {secret.secretKey}
              </p>
            </details>
            <CodeField value={code} onChange={setCode} />
            <button className={buttonClass("primary")} disabled={busy}>
              {busy ? "Checking…" : "Turn on"}
            </button>
          </form>
        )}
        <button className="text-sm text-emerald-800 hover:underline" onClick={() => signOut(auth)}>
          Sign out
        </button>
      </div>
    </main>
  );
}
