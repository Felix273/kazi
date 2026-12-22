"use client";

import React, { useState } from "react";
import Link from "next/link";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { db } from "@/lib/firebase";
import { ago, toDate } from "@/lib/format";
import { Row, Rows, useRows } from "@/lib/useRows";
import { Card, ErrorNote, PageHeader, Stat } from "@/components/ui";
import { HistoryList } from "@/components/History";
import { isStuck, useQueues } from "@/context/QueueContext";

const DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const dayLabel = (date: Date) =>
  date.toLocaleDateString("en-KE", { day: "numeric", month: "short", timeZone: "Africa/Nairobi" });

function oldest(rows: Row[], field = "createdAt") {
  const times = rows.map((row) => toDate(row[field])?.getTime()).filter(Boolean) as number[];
  return times.length ? new Date(Math.min(...times)) : null;
}

export default function OverviewPage() {
  const queues = useQueues();
  const [since] = useState(() => new Date(Date.now() - (DAYS - 1) * DAY_MS));
  const recent = (name: string) => () =>
    query(collection(db, name), where("createdAt", ">=", since), orderBy("createdAt", "desc"), limit(2000));
  const jobs = useRows("overview:jobs", recent("jobs"));
  const users = useRows("overview:users", recent("users"));
  const history = useRows("overview:history", () =>
    query(collection(db, "adminAudit"), orderBy("createdAt", "desc"), limit(8))
  );

  const stuck = queues.withdrawals.rows.filter((row) => isStuck(row, queues.now));
  const work: { label: string; href: string; data: Rows; rows?: Row[]; field?: string }[] = [
    { label: "IDs to check", href: "/verifications", data: queues.verifications, field: "submittedAt" },
    { label: "Open disputes", href: "/disputes", data: queues.disputes },
    { label: "Refunds to send", href: "/payments", data: queues.refunds, field: "refundRequestedAt" },
    { label: "Payments to review", href: "/payments?tab=needs_review", data: queues.reviews },
    { label: "Stuck withdrawals", href: "/payments?tab=processing", data: queues.withdrawals, rows: stuck },
    { label: "Alerts", href: "/alerts", data: queues.alerts },
  ];

  const days = Array.from({ length: DAYS }, (_, index) => ({
    day: dayLabel(new Date(since.getTime() + index * DAY_MS)),
    jobs: 0,
  }));
  jobs.rows.forEach((job) => {
    const created = toDate(job.createdAt);
    const day = created && days.find((item) => item.day === dayLabel(created));
    if (day) day.jobs++;
  });
  const hired = jobs.rows.filter((job) => job.hiredWorkerId).length;
  const count = (data: Rows, value: number) => (data.loading ? "…" : data.error ? "—" : value);

  return (
    <>
      <PageHeader title="Overview" description="What is waiting for the team, and how the marketplace is doing." />

      <section aria-label="Waiting for the team" className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {work.map(({ label, href, data, rows = data.rows, field }) => {
          const first = oldest(rows, field);
          return (
            <Link
              key={label}
              href={href}
              className={`block p-5 rounded-xl border bg-white hover:border-slate-400 ${
                rows.length ? "border-amber-400" : "border-slate-200"
              }`}
            >
              <p className="text-sm text-slate-600">{label}</p>
              <p className="text-3xl font-semibold mt-1">{count(data, rows.length)}</p>
              <p className="text-sm text-slate-600 mt-1">
                {data.error
                  ? "Could not load"
                  : data.loading
                    ? "Loading"
                    : first
                      ? `Oldest: ${ago(first, queues.now)}`
                      : "Nothing waiting"}
              </p>
            </Link>
          );
        })}
      </section>

      <h2 className="text-lg font-semibold pt-2">Last {DAYS} days</h2>
      {(jobs.error || users.error) && <ErrorNote>{jobs.error || users.error}</ErrorNote>}
      <div className="grid sm:grid-cols-3 gap-4">
        <Stat label="New users" value={count(users, users.rows.length)} />
        <Stat label="Jobs posted" value={count(jobs, jobs.rows.length)} />
        <Stat
          label="Of those, hired"
          value={count(jobs, hired)}
          note={jobs.rows.length ? `${Math.round((hired / jobs.rows.length) * 100)}% of jobs posted` : undefined}
        />
      </div>
      <div className="grid lg:grid-cols-2 gap-6">
        <Card title="Jobs posted per day">
          <div className="h-60" role="img" aria-label={days.map((d) => `${d.day}: ${d.jobs}`).join(", ")}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={days} margin={{ left: -24, right: 4, top: 8 }}>
                <CartesianGrid vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fill: "#475569", fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={16} />
                <YAxis allowDecimals={false} tick={{ fill: "#475569", fontSize: 12 }} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ fill: "#f1f5f9" }} />
                <Bar dataKey="jobs" name="Jobs" fill="#059669" radius={[4, 4, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card
          title="Latest staff actions"
          action={<Link href="/audit" className="text-sm text-emerald-800 hover:underline">See all</Link>}
        >
          <HistoryList data={history} />
        </Card>
      </div>
    </>
  );
}
