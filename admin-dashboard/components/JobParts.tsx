"use client";

import React from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, words } from "@/lib/format";
import { Row, useRows } from "@/lib/useRows";
import { Card, DataTable } from "@/components/ui";
import { Person } from "@/components/people";
import { PaymentTable } from "@/components/PaymentTable";

export function MapLink({ point, children }: { point: any; children: React.ReactNode }) {
  if (typeof point?.latitude !== "number") return <span className="text-slate-500">—</span>;
  return (
    <a
      className="text-emerald-800 font-medium hover:underline"
      target="_blank"
      rel="noopener noreferrer"
      href={`https://www.google.com/maps/search/?api=1&query=${point.latitude},${point.longitude}`}
    >
      {children}
    </a>
  );
}

export function JobPayments({ jobId }: { jobId: string }) {
  const data = useRows(`job-payments:${jobId}`, () =>
    query(collection(db, "transactions"), where("jobId", "==", jobId), orderBy("createdAt", "desc"), limit(50))
  );
  return (
    <Card title="Payments" flush>
      <PaymentTable data={data} empty="No payments for this job." />
    </Card>
  );
}

export function JobCheckIns({ jobId }: { jobId: string }) {
  const data = useRows(`job-checkins:${jobId}`, () =>
    query(collection(db, "checkins"), where("jobId", "==", jobId), orderBy("timestamp", "desc"), limit(20))
  );
  return (
    <Card title="Check-ins" flush>
      <DataTable<Row>
        data={data}
        empty="The worker has not checked in."
        columns={[
          { label: "Time", cell: (row) => dateTime(row.timestamp) },
          { label: "What", cell: (row) => words(row.type) },
          { label: "Worker", cell: (row) => <Person id={row.workerId} /> },
          { label: "Where", cell: (row) => <MapLink point={row.location}>Open map</MapLink> },
        ]}
      />
    </Card>
  );
}
