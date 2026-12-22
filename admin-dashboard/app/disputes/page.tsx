"use client";

import React, { useState } from "react";
import Link from "next/link";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, words } from "@/lib/format";
import { Row, useRows } from "@/lib/useRows";
import { Badge, Card, DataTable, LoadMore, PageHeader, Tabs, buttonClass } from "@/components/ui";
import { Person } from "@/components/people";
import { useQueues } from "@/context/QueueContext";

const PAGE = 50;

export default function DisputesPage() {
  const { disputes } = useQueues();
  const [status, setStatus] = useState<"open" | "resolved">("open");
  const [shown, setShown] = useState(PAGE);
  const data = useRows(`disputes:${status}:${shown}`, () =>
    query(collection(db, "disputes"), where("status", "==", status), orderBy("createdAt", "desc"), limit(shown))
  );

  return (
    <>
      <PageHeader title="Disputes" description="The job's money stays frozen until you decide." />
      <Tabs
        label="Status"
        value={status}
        onChange={(value) => {
          setStatus(value);
          setShown(PAGE);
        }}
        options={[
          { value: "open", label: "Open", count: disputes.rows.length },
          { value: "resolved", label: "Resolved" },
        ]}
      />
      <Card flush>
        <DataTable<Row>
          data={data}
          empty={status === "open" ? "No open disputes." : "No resolved disputes."}
          columns={[
            { label: "Filed", cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
            {
              label: "Reason",
              cell: (row) => (
                <>
                  <p className="font-medium">{row.reasonLabel || row.reason}</p>
                  <p className="text-slate-700 max-w-sm line-clamp-2">{row.description}</p>
                </>
              ),
            },
            { label: "Filed by", cell: (row) => <Person id={row.reporterId} /> },
            { label: "Against", cell: (row) => <Person id={row.reportedId} /> },
            {
              label: "Status",
              cell: (row) => (
                <>
                  <Badge status={row.status} />
                  {row.outcome && <p className="text-slate-600 mt-1">{words(row.outcome)}</p>}
                </>
              ),
            },
            {
              label: "",
              cell: (row) => (
                <Link
                  className={buttonClass(row.status === "open" ? "primary" : "plain")}
                  href={`/disputes/detail?id=${encodeURIComponent(row.id)}`}
                >
                  {row.status === "open" ? "Review" : "View"}
                </Link>
              ),
            },
          ]}
        />
        <LoadMore shown={data.rows.length} limit={shown} onMore={() => setShown(shown + PAGE)} />
      </Card>
    </>
  );
}
