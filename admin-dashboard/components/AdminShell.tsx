"use client";

import React, { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { signOut } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { QueueProvider } from "@/context/QueueContext";
import { TwoStepSetup } from "@/components/TwoStepSetup";
import SidebarNav from "@/components/SidebarNav";
import { buttonClass } from "@/components/ui";

/** Nothing loads until an admin has passed both sign-in steps. The database enforces this too. */
export default function AdminShell({ children }: { children: React.ReactNode }) {
  const { user, isAdmin, hasSecondStep, loading } = useAuth();
  const router = useRouter();
  const isLogin = usePathname().replace(/\/$/, "") === "/login";

  useEffect(() => {
    if (!loading && !user && !isLogin) router.replace("/login");
  }, [loading, user, isLogin, router]);

  if (isLogin) return <main className="min-h-screen bg-slate-950">{children}</main>;
  if (loading || !user) {
    return <p className="min-h-screen grid place-items-center text-slate-600">Loading…</p>;
  }
  if (!isAdmin) {
    return (
      <main className="min-h-screen grid place-items-center p-6">
        <div className="max-w-sm text-center space-y-3">
          <h1 className="text-xl font-bold">No back office access</h1>
          <p className="text-slate-700">
            {user.email} is not on the Kazi team. If someone just added you, sign out and back in.
          </p>
          <button className={buttonClass("primary")} onClick={() => signOut(auth)}>
            Sign out
          </button>
        </div>
      </main>
    );
  }
  if (!hasSecondStep) return <TwoStepSetup key={user.uid} user={user} />;
  return (
    <QueueProvider>
      <div className="min-h-screen lg:flex">
        <SidebarNav />
        <main className="flex-1 min-w-0 p-4 sm:p-8">
          <div className="max-w-6xl mx-auto space-y-6">{children}</div>
        </main>
      </div>
    </QueueProvider>
  );
}
