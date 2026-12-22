"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { db } from "@/lib/firebase";
import { downloadCsv, isDemo, kes, sum, toDate } from "@/lib/format";
import { Row, useRows } from "@/lib/useRows";
import { useQueues } from "@/context/QueueContext";
import { Card, ErrorNote, ExportButton, Facts, PageHeader, Stat, Tabs } from "@/components/ui";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ROWS = 5000;
const real = (rows: Row[]) => rows.filter((row) => !isDemo(row));

const count = (rows: Row[], noun: string) => `${rows.length} ${noun}${rows.length === 1 ? "" : "s"}`;

/** Kazi keeps what the employer paid minus what the worker earned. */
const jobFee = (payment: Row) => (payment.amount || 0) - Math.min(payment.workerEarns || 0, payment.amount || 0);

export default function FinancePage() {
  const { refunds, withdrawals } = useQueues();
  const [days, setDays] = useState<"7" | "30" | "90" | "365">("30");
  const since = useMemo(() => new Date(Date.now() - (Number(days) - 1) * DAY_MS), [days]);
  const held = useRows("finance:held", () =>
    query(collection(db, "transactions"), where("status", "in", ["escrowed", "frozen"]))
  );
  const wallets = useRows("finance:wallets", () => query(collection(db, "wallets"), where("balanceKES", ">", 0)));
  const period = useRows(`finance:${days}`, () =>
    query(collection(db, "transactions"), where("createdAt", ">=", since), orderBy("createdAt", "desc"), limit(MAX_ROWS))
  );

  const jobsHeld = sum(real(held.rows), (row) => row.amount);
  const refundsDue = sum(real(refunds.rows), (row) => row.amount);
  const inWallets = sum(wallets.rows, (row) => row.balanceKES);
  const leaving = sum(real(withdrawals.rows), (row) => row.amount);
  const owedLoading = held.loading || wallets.loading || refunds.loading || withdrawals.loading;
  const owedError = held.error || wallets.error || refunds.error || withdrawals.error;

  const rows = real(period.rows);
  const jobPayments = rows.filter((row) => row.type === "job_payment");
  const released = jobPayments.filter((row) => row.status === "released");
  const boosts = rows.filter((row) => row.type === "boost" && row.status === "completed");
  const paidIn = jobPayments.filter((row) =>
    ["escrowed", "frozen", "released", "refund_due", "refunded"].includes(row.status)
  );
  const refunded = rows.filter((row) => row.status === "refunded");
  const paidOut = rows.filter((row) => row.type === "withdrawal" && row.status === "completed");
  const fees = sum(released, jobFee);
  const boostIncome = sum(boosts, (row) => row.amount);

  const byMonth = Number(days) > 90;
  const label = (date: Date) =>
    date.toLocaleDateString("en-KE", {
      timeZone: "Africa/Nairobi",
      ...(byMonth ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" }),
    });
  const buckets: { label: string; fees: number; boosts: number }[] = [];
  for (let index = 0; index < Number(days); index++) {
    const name = label(new Date(since.getTime() + index * DAY_MS));
    if (buckets[buckets.length - 1]?.label !== name) buckets.push({ label: name, fees: 0, boosts: 0 });
  }
  const add = (row: Row, key: "fees" | "boosts", value: number) => {
    const date = toDate(row.createdAt);
    const bucket = date && buckets.find((item) => item.label === label(date));
    if (bucket) bucket[key] += value;
  };
  released.forEach((row) => add(row, "fees", jobFee(row)));
  boosts.forEach((row) => add(row, "boosts", row.amount));
  const show = (value: number) => (period.loading ? "…" : period.error ? "—" : kes(value));
  const showOwed = (value: number) => (owedLoading ? "…" : owedError ? "—" : kes(value));

  return (
    <>
      <PageHeader title="Finance" description="Calculated from recorded payments. Demo payments are left out.">
        <ExportButton
          disabled={period.loading || Boolean(period.error)}
          onClick={() =>
            downloadCsv(
              `income-${days}-days`,
              [byMonth ? "Month" : "Day", "Job fees KES", "Boosts KES", "Total KES"],
              buckets.map((item) => [item.label, item.fees, item.boosts, item.fees + item.boosts])
            )
          }
        />
      </PageHeader>

      {owedError && <ErrorNote>{owedError}</ErrorNote>}
      <Card
        title={`Other people's money Kazi holds: ${showOwed(jobsHeld + refundsDue + inWallets + leaving)}`}
        description="Your M-Pesa balance should be at least this much. If it is lower, find out why before paying anyone."
      >
        <Facts
          items={[
            ["Held for jobs", showOwed(jobsHeld)],
            [
              "Refunds to send",
              <span key="r">
                {showOwed(refundsDue)}{" "}
                {refunds.rows.length > 0 && (
                  <Link className="text-emerald-800 hover:underline" href="/payments">
                    Send them
                  </Link>
                )}
              </span>,
            ],
            ["In worker wallets", showOwed(inWallets)],
            ["Withdrawals being sent", showOwed(leaving)],
          ]}
        />
        <p className="mt-4 text-sm text-slate-600">
          Wallets include anything earned while testing in demo mode, because a balance does not record where it came
          from. Clear test wallets before launch.
        </p>
      </Card>

      <div className="pt-2">
        <Tabs
          label="Period"
          value={days}
          onChange={setDays}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "90", label: "90 days" },
            { value: "365", label: "12 months" },
          ]}
        />
      </div>
      {period.error && <ErrorNote>{period.error}</ErrorNote>}
      {period.rows.length === MAX_ROWS && (
        <ErrorNote>
          This period has more than {MAX_ROWS.toLocaleString()} payments, so the figures below are too low. Choose a
          shorter period.
        </ErrorNote>
      )}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <Stat label="Kazi's income" value={show(fees + boostIncome)} note={`Job fees ${show(fees)}, boosts ${show(boostIncome)}`} />
        <Stat label="Employers paid for jobs" value={show(sum(paidIn, (row) => row.amount))} note={count(paidIn, "payment")} />
        <Stat label="Workers withdrew" value={show(sum(paidOut, (row) => row.amount))} note={count(paidOut, "withdrawal")} />
        <Stat label="Refunded" value={show(sum(refunded, (row) => row.refundedAmount))} note={count(refunded, "refund")} />
        <Stat
          label="Average job payment"
          value={paidIn.length ? show(Math.round(sum(paidIn, (row) => row.amount) / paidIn.length)) : "—"}
        />
      </div>
      <Card
        title="Kazi's income"
        description="By the date the employer paid. Job fees count once the worker has been paid. M-Pesa charges are not deducted."
      >
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={buckets} margin={{ left: 0, right: 4, top: 8 }}>
              <CartesianGrid vertical={false} stroke="#e2e8f0" />
              <XAxis dataKey="label" tick={{ fill: "#475569", fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={20} />
              <YAxis tick={{ fill: "#475569", fontSize: 12 }} tickLine={false} axisLine={false} width={56} />
              <Tooltip cursor={{ fill: "#f1f5f9" }} formatter={(value) => kes(Number(value))} />
              <Legend formatter={(value) => <span className="text-slate-700 text-sm">{value}</span>} />
              <Bar dataKey="fees" name="Job fees" stackId="income" fill="#059669" stroke="#fff" strokeWidth={1} maxBarSize={24} />
              <Bar dataKey="boosts" name="Boosts" stackId="income" fill="#2563eb" stroke="#fff" strokeWidth={1} maxBarSize={24} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-emerald-800">Show as a table</summary>
          <table className="mt-2 w-full max-w-md text-left tabular-nums">
            <thead>
              <tr className="text-slate-600">
                <th className="py-1 font-medium">{byMonth ? "Month" : "Day"}</th>
                <th className="py-1 font-medium text-right">Job fees</th>
                <th className="py-1 font-medium text-right">Boosts</th>
              </tr>
            </thead>
            <tbody>
              {buckets
                .filter((item) => item.fees || item.boosts)
                .map((item) => (
                  <tr key={item.label}>
                    <td className="py-1">{item.label}</td>
                    <td className="py-1 text-right">{kes(item.fees)}</td>
                    <td className="py-1 text-right">{kes(item.boosts)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </details>
      </Card>
    </>
  );
}
