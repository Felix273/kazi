"use client";

import React, { useState } from "react";
import Link from "next/link";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, words } from "@/lib/format";
import { Row, useRows } from "@/lib/useRows";
import { Badge, Card, DataTable, PageHeader, Tabs } from "@/components/ui";
import { JobLink, Person } from "@/components/people";
import { ActionButton, reasonField } from "@/components/ActionButton";
import { useQueues } from "@/context/QueueContext";

export default function AlertsPage() {
  const { alerts } = useQueues();
  const [status, setStatus] = useState<"open" | "resolved">("open");
  const resolved = useRows(`alerts:${status}`, () =>
    status === "open"
      ? null
      : query(collection(db, "adminAlerts"), where("status", "==", "resolved"), orderBy("createdAt", "desc"), limit(100))
  );

  return (
    <>
      <PageHeader title="Alerts" description="Things the app or a user raised for the team." />
      <Tabs
        label="Status"
        value={status}
        onChange={setStatus}
        options={[
          { value: "open", label: "Open", count: alerts.rows.length },
          { value: "resolved", label: "Closed" },
        ]}
      />
      <Card flush>
        <DataTable<Row>
          data={status === "open" ? alerts : resolved}
          empty={status === "open" ? "No open alerts." : "No closed alerts."}
          columns={[
            { label: "Date", cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
            {
              label: "Alert",
              cell: (row) => (
                <>
                  <p className="font-medium">{words(row.type)}</p>
                  <p className="text-slate-700 max-w-md break-words">{row.message}</p>
                </>
              ),
            },
            { label: "Person", cell: (row) => <Person id={row.userId} /> },
            {
              label: "About",
              cell: (row) =>
                row.disputeId ? (
                  <Link className="text-emerald-800 font-medium hover:underline" href={`/disputes/detail?id=${encodeURIComponent(row.disputeId)}`}>
                    View dispute
                  </Link>
                ) : row.type === "payment_review" ? (
                  <Link className="text-emerald-800 font-medium hover:underline" href="/payments?tab=needs_review">
                    View payment
                  </Link>
                ) : (
                  <JobLink id={row.jobId} />
                ),
            },
            {
              label: "",
              cell: (row) =>
                row.status === "open" ? (
                  <ActionButton
                    label="Close"
                    title="Close this alert"
                    description={
                      row.type === "payment_review"
                        ? "This only hides the alert. Settle the payment itself on the Payments page."
                        : "Close it once it has been dealt with."
                    }
                    confirm="Close alert"
                    action="adminResolveAlert"
                    data={{ alertId: row.id }}
                    fields={[{ ...reasonField("What was done about it."), label: "Note" }]}
                  />
                ) : (
                  <Badge status="resolved" />
                ),
            },
          ]}
        />
      </Card>
    </>
  );
}
