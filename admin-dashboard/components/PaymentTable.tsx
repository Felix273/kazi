"use client";

import React from "react";
import { dateTime, isDemo, kes, words } from "@/lib/format";
import type { Row, Rows } from "@/lib/useRows";
import { Badge, DataTable } from "@/components/ui";
import { JobLink, Person } from "@/components/people";
import { PaymentActions } from "@/components/PaymentActions";

export const receiptOf = (payment: Row) =>
  payment.settlementReceipt || payment.mpesaReceiptNumber || "";

export function PaymentTable({ data, rows, empty }: { data: Rows; rows?: Row[]; empty: string }) {
  return (
    <DataTable<Row>
      data={data}
      rows={rows}
      empty={empty}
      columns={[
        { label: "Date", cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
        {
          label: "Type",
          cell: (row) => (
            <>
              <p>{words(row.type)}</p>
              {row.jobId && <JobLink id={row.jobId} />}
            </>
          ),
        },
        { label: "Person", cell: (row) => <Person id={row.userId} /> },
        { label: "Amount", numeric: true, cell: (row) => kes(row.amount) },
        {
          label: "Status",
          cell: (row) => (
            <div className="space-y-1">
              <div className="flex gap-1">
                <Badge status={row.status} />
                {isDemo(row) && <Badge status="demo" />}
              </div>
              {(row.reviewReason || row.failureReason) && (
                <p className="text-slate-600 max-w-xs">{row.reviewReason || row.failureReason}</p>
              )}
            </div>
          ),
        },
        { label: "Receipt", cell: (row) => receiptOf(row) || <span className="text-slate-500">—</span> },
        { label: "", cell: (row) => <PaymentActions payment={row} /> },
      ]}
    />
  );
}
