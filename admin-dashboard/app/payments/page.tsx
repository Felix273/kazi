"use client";

import React, { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, downloadCsv, isDemo } from "@/lib/format";
import { useRows } from "@/lib/useRows";
import { Card, ExportButton, LoadMore, PageHeader, Tabs, inputClass } from "@/components/ui";
import { PaymentTable, receiptOf } from "@/components/PaymentTable";
import { useQueues } from "@/context/QueueContext";

const PAGE = 50;
type Tab = "refund_due" | "needs_review" | "processing" | "all";
const HELP: Record<Tab, string> = {
  refund_due: "Send each refund in the M-Pesa portal, then record its receipt here. Kazi never sends refunds itself.",
  needs_review: "Payments that did not match a job or an amount. Check each one in the M-Pesa portal.",
  processing: "Withdrawals Safaricom has not confirmed. After 30 minutes you can settle them by hand.",
  all: "Every payment, newest first.",
};

function Payments() {
  const requested = useSearchParams().get("tab") as Tab | null;
  const queues = useQueues();
  const [tab, setTab] = useState<Tab>(requested && requested in HELP ? requested : "refund_due");
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);
  const all = useRows(`payments:${tab === "all"}:${type}:${shown}`, () => {
    if (tab !== "all") return null;
    const base = collection(db, "transactions");
    return type
      ? query(base, where("type", "==", type), orderBy("createdAt", "desc"), limit(shown))
      : query(base, orderBy("createdAt", "desc"), limit(shown));
  });
  // Finds old payments too, not only the ones already on screen.
  const receipt = search.trim().toUpperCase();
  const byReceipt = useRows(`receipt:${receipt}`, () =>
    tab === "all" && /^[A-Z0-9-]{8,}$/.test(receipt)
      ? query(collection(db, "transactions"), where("mpesaReceiptNumber", "==", receipt))
      : null
  );
  const data = {
    refund_due: queues.refunds,
    needs_review: queues.reviews,
    processing: queues.withdrawals,
    all,
  }[tab];
  const matches = data.rows.filter((row) =>
    [receiptOf(row), row.phone, row.id, row.jobId].some((value) =>
      String(value || "").toUpperCase().includes(receipt)
    )
  );
  const rows = receipt
    ? [...matches, ...byReceipt.rows.filter((row) => !matches.some((match) => match.id === row.id))]
    : data.rows;

  return (
    <>
      <PageHeader title="Payments" description={HELP[tab]}>
        <ExportButton
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsv(
              `payments-${tab}`,
              ["Date", "Type", "Status", "Amount KES", "Phone", "Receipt", "Demo", "User ID", "Job ID", "Payment ID"],
              rows.map((row) => [
                dateTime(row.createdAt),
                row.type,
                row.status,
                row.amount,
                row.phone,
                receiptOf(row),
                isDemo(row) ? "yes" : "no",
                row.userId,
                row.jobId,
                row.id,
              ])
            )
          }
        />
      </PageHeader>
      <Tabs
        label="Payments to show"
        value={tab}
        onChange={(value) => {
          setTab(value);
          setSearch("");
        }}
        options={[
          { value: "refund_due", label: "Refunds to send", count: queues.refunds.rows.length },
          { value: "needs_review", label: "To review", count: queues.reviews.rows.length },
          { value: "processing", label: "Withdrawals sending", count: queues.withdrawals.rows.length },
          { value: "all", label: "All payments" },
        ]}
      />
      {tab === "all" && (
        <div className="grid sm:grid-cols-2 gap-3 max-w-xl">
          <label className="text-sm font-medium text-slate-800">
            Search
            <input
              className={`${inputClass} mt-1`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Receipt, phone or ID"
            />
          </label>
          <label className="text-sm font-medium text-slate-800">
            Type
            <select
              className={`${inputClass} mt-1`}
              value={type}
              onChange={(event) => {
                setType(event.target.value);
                setShown(PAGE);
              }}
            >
              <option value="">All types</option>
              <option value="job_payment">Job payments</option>
              <option value="boost">Boosts</option>
              <option value="earning">Worker earnings</option>
              <option value="withdrawal">Withdrawals</option>
            </select>
          </label>
        </div>
      )}
      <Card flush>
        <PaymentTable data={data} rows={rows} empty={tab === "all" ? "No payments found." : "Nothing waiting."} />
        {tab === "all" && (
          <LoadMore shown={all.rows.length} limit={shown} onMore={() => setShown(shown + PAGE)} />
        )}
      </Card>
      {tab === "all" && receipt && all.rows.length === shown && (
        <p className="text-sm text-slate-600">
          Phone numbers and IDs are only searched in the {shown} newest payments. Full receipt numbers are searched
          everywhere.
        </p>
      )}
    </>
  );
}

export default function PaymentsPage() {
  return (
    <Suspense>
      <Payments />
    </Suspense>
  );
}
