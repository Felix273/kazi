"use client";

import React from "react";
import { dateTime } from "@/lib/format";
import type { Row, Rows } from "@/lib/useRows";
import { DataTable } from "@/components/ui";
import { JobLink, Person } from "@/components/people";
import { ActionButton, reasonField } from "@/components/ActionButton";

export function ReviewTable({ data, empty }: { data: Rows; empty: string }) {
  return (
    <DataTable<Row>
      data={data}
      empty={empty}
      columns={[
        { label: "Date", cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
        { label: "Stars", cell: (row) => <span className="whitespace-nowrap">{row.stars} of 5</span> },
        {
          label: "Comment",
          cell: (row) => <p className="max-w-md break-words whitespace-pre-wrap">{row.comment || "—"}</p>,
        },
        { label: "From", cell: (row) => <Person id={row.reviewerId} /> },
        { label: "About", cell: (row) => <Person id={row.revieweeId} /> },
        { label: "Job", cell: (row) => <JobLink id={row.jobId} /> },
        {
          label: "",
          cell: (row) => (
            <ActionButton
              kind="danger"
              label="Remove"
              title="Remove this review?"
              description="It disappears from the app and the average is recalculated. A copy stays in the staff history. This cannot be undone."
              confirm="Remove review"
              action="adminRemoveRating"
              data={{ ratingId: row.id }}
              fields={[reasonField("Such as abuse or private details. A low rating alone is not a reason.")]}
            />
          ),
        },
      ]}
    />
  );
}
