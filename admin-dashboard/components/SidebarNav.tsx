"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "firebase/auth";
import {
  AlertTriangle,
  Bell,
  Briefcase,
  Calculator,
  FileText,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  MessageSquare,
  Receipt,
  ShieldCheck,
  Star,
  TrendingUp,
  UserCog,
  Users,
  X,
} from "lucide-react";
import { auth, usesEmulators } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { isStuck, useQueues } from "@/context/QueueContext";

export default function SidebarNav() {
  const { user } = useAuth();
  const queues = useQueues();
  const pathname = usePathname().replace(/\/$/, "") || "/";
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  const paymentsWaiting =
    queues.refunds.rows.length +
    queues.reviews.rows.length +
    queues.withdrawals.rows.filter((row) => isStuck(row, queues.now)).length;

  const groups = [
    {
      label: "Needs attention",
      links: [
        { href: "/", label: "Overview", icon: LayoutDashboard },
        { href: "/verifications", label: "ID checks", icon: ShieldCheck, count: queues.verifications.rows.length },
        { href: "/disputes", label: "Disputes", icon: AlertTriangle, count: queues.disputes.rows.length },
        { href: "/payments", label: "Payments", icon: Receipt, count: paymentsWaiting },
        { href: "/alerts", label: "Alerts", icon: Bell, count: queues.alerts.rows.length },
      ],
    },
    {
      label: "Marketplace",
      links: [
        { href: "/users", label: "Users", icon: Users },
        { href: "/jobs", label: "Jobs", icon: Briefcase },
        { href: "/reviews", label: "Reviews", icon: Star },
        { href: "/messages", label: "Messages", icon: MessageSquare },
      ],
    },
    {
      label: "Business",
      links: [
        { href: "/finance", label: "Finance", icon: TrendingUp },
        { href: "/neighborhoods", label: "Neighbourhoods", icon: MapPin },
        { href: "/pricing", label: "Category rates", icon: Calculator },
      ],
    },
    {
      label: "Administration",
      links: [
        { href: "/team", label: "Team", icon: UserCog },
        { href: "/audit", label: "Staff history", icon: FileText },
      ],
    },
  ];

  return (
    <aside className="lg:w-60 shrink-0 bg-slate-900 text-slate-200 lg:sticky lg:top-0 lg:h-screen flex flex-col">
      <div className="flex items-center justify-between px-5 py-4">
        <p className="font-bold text-lg text-white">Kazi back office</p>
        <button
          className="lg:hidden p-2 rounded-lg hover:bg-slate-800"
          aria-expanded={open}
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen(!open)}
        >
          {open ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>
      <div className={`${open ? "flex" : "hidden"} lg:flex flex-col flex-1 min-h-0`}>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 space-y-5 pb-4">
          {groups.map((group) => (
            <div key={group.label}>
              <p className="px-3 text-xs font-medium text-slate-400 mb-1">{group.label}</p>
              {group.links.map(({ href, label, icon: Icon, count }: any) => {
                const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
                return (
                  <Link
                    key={href}
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium ${
                      active ? "bg-emerald-700 text-white" : "text-slate-200 hover:bg-slate-800"
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden />
                    <span className="flex-1">{label}</span>
                    {count > 0 && (
                      <span className="px-2 rounded-full bg-amber-300 text-slate-900 text-xs font-semibold">
                        {count}
                        <span className="sr-only"> waiting</span>
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="p-4 border-t border-slate-800 text-sm space-y-2">
          {usesEmulators && <p className="text-amber-300">Test data (emulators)</p>}
          <p className="truncate text-slate-300">{user?.email}</p>
          <button
            onClick={() => signOut(auth)}
            className="flex items-center gap-2 text-slate-200 hover:text-white"
          >
            <LogOut className="w-4 h-4" aria-hidden /> Sign out
          </button>
        </div>
      </div>
    </aside>
  );
}
