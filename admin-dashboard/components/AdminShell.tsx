"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Briefcase,
  Users,
  AlertTriangle,
  LayoutDashboard,
  Shield,
  LogOut,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";

export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isAdmin, loading, signOut } = useAuth();
  const isLoginPage = pathname === "/login";

  useEffect(() => {
    if (!loading && !isLoginPage && !user) {
      router.replace("/login");
    }
  }, [loading, isLoginPage, user, router]);

  if (isLoginPage) {
    return <>{children}</>;
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        Checking administrator session...
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white rounded-2xl border border-red-200 p-8 text-center space-y-4 shadow-sm">
          <Shield className="w-10 h-10 text-red-600 mx-auto" />
          <h1 className="text-xl font-bold text-slate-900">Admin access required</h1>
          <p className="text-sm text-slate-600">
            This account does not have the required administrator claim.
          </p>
          <button
            onClick={async () => {
              await signOut();
              router.replace("/login");
            }}
            className="px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-semibold hover:bg-slate-800"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-transparent">
      <aside className="w-72 flex flex-col justify-between border-r border-slate-200/80 bg-slate-950 text-slate-100 shadow-[0_0_40px_rgba(15,23,42,0.08)]">
        <div>
          <div className="flex items-center space-x-3 px-4 py-5 border-b border-slate-800/90 mb-6">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-green-500 to-emerald-600 flex items-center justify-center font-bold text-lg text-white shadow-lg shadow-green-600/30">
              K
            </div>
            <div>
              <h2 className="font-bold text-base text-white leading-tight">KAZI ADMIN</h2>
              <p className="text-[11px] text-slate-400">Nairobi Marketplace</p>
            </div>
          </div>

          <nav className="space-y-2 px-3">
            <Link
              href="/"
              className="group flex items-center space-x-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 transition-all hover:bg-slate-800 hover:text-white"
            >
              <LayoutDashboard className="w-4 h-4 text-green-400 transition-colors group-hover:text-green-300" />
              <span>Overview</span>
            </Link>

            <Link
              href="/users"
              className="group flex items-center space-x-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 transition-all hover:bg-slate-800 hover:text-white"
            >
              <Users className="w-4 h-4 text-blue-400 transition-colors group-hover:text-blue-300" />
              <span>User & Verification</span>
            </Link>

            <Link
              href="/jobs"
              className="group flex items-center space-x-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 transition-all hover:bg-slate-800 hover:text-white"
            >
              <Briefcase className="w-4 h-4 text-amber-400 transition-colors group-hover:text-amber-300" />
              <span>Jobs & Escrow</span>
            </Link>

            <Link
              href="/disputes"
              className="group flex items-center space-x-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-300 transition-all hover:bg-slate-800 hover:text-white"
            >
              <AlertTriangle className="w-4 h-4 text-red-400 transition-colors group-hover:text-red-300" />
              <span>Dispute Center</span>
            </Link>
          </nav>
        </div>

        <div className="px-4 py-4 border-t border-slate-800 bg-slate-900/60 text-xs text-slate-400 space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center">
              <Shield className="w-3.5 h-3.5 mr-1.5 text-green-400" /> Admin secured
            </span>
            <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.14em] text-slate-300">
              v1.0.0
            </span>
          </div>
          <button
            onClick={async () => {
              await signOut();
              router.replace("/login");
            }}
            className="w-full flex items-center justify-center space-x-2 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 p-6 lg:p-8">
        <div className="mx-auto max-w-7xl">{children}</div>
      </main>
    </div>
  );
}
