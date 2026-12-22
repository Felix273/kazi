"use client";

import React, { useState } from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, downloadCsv, kes } from "@/lib/format";
import { Row, useRows } from "@/lib/useRows";
import { Badge, Card, DataTable, ExportButton, LoadMore, PageHeader, Tabs, inputClass } from "@/components/ui";
import { JobLink, Person } from "@/components/people";

const PAGE = 50;
type Status = "" | "open" | "payment_pending" | "hired" | "completed" | "cancelled";

export default function JobsPage() {
  const [status, setStatus] = useState<Status>("");
  const [shown, setShown] = useState(PAGE);
  const [search, setSearch] = useState("");
  const data = useRows(`jobs:${status}:${shown}`, () => {
    const jobs = collection(db, "jobs");
    return status
      ? query(jobs, where("status", "==", status), orderBy("createdAt", "desc"), limit(shown))
      : query(jobs, orderBy("createdAt", "desc"), limit(shown));
  });
  const wanted = search.trim().toLowerCase();
  const rows = data.rows.filter((row) =>
    [row.title, row.category, row.neighborhood, row.employerName, row.hiredWorkerName, row.id].some((value) =>
      String(value || "").toLowerCase().includes(wanted)
    )
  );

  return (
    <>
      <PageHeader title="Jobs" description="Newest first. Open a job to see its payments and applicants, or to cancel it.">
        <ExportButton
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsv(
              "jobs",
              ["Title", "Category", "Neighbourhood", "Status", "Payment", "Salary KES", "Employer pays KES", "Worker earns KES", "Employer ID", "Worker ID", "Posted", "Job ID"],
              rows.map((row) => [
                row.title,
                row.category,
                row.neighborhood,
                row.status,
                row.paymentStatus,
                row.salaryKES,
                row.employerPaysKES,
                row.workerEarnsKES,
                row.employerId,
                row.hiredWorkerId,
                dateTime(row.createdAt),
                row.id,
              ])
            )
          }
        />
      </PageHeader>
      <Tabs
        label="Status"
        value={status}
        onChange={(value) => {
          setStatus(value);
          setShown(PAGE);
        }}
        options={[
          { value: "", label: "All" },
          { value: "open", label: "Open" },
          { value: "payment_pending", label: "Paying" },
          { value: "hired", label: "Hired" },
          { value: "completed", label: "Completed" },
          { value: "cancelled", label: "Cancelled" },
        ]}
      />
      <label className="block text-sm font-medium text-slate-800 max-w-xs">
        Filter the {data.rows.length} jobs below
        <input
          className={`${inputClass} mt-1`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Title, place, name or ID"
        />
      </label>
      <Card flush>
        <DataTable<Row>
          data={data}
          rows={rows}
          empty={wanted ? "No loaded job matches. Load more, or clear the filter." : "No jobs here."}
          columns={[
            {
              label: "Job",
              cell: (row) => (
                <>
                  <JobLink id={row.id}>{row.title}</JobLink>
                  <p className="text-slate-600">
                    {row.category}, {row.neighborhood}
                  </p>
                </>
              ),
            },
            { label: "Employer", cell: (row) => <Person id={row.employerId} /> },
            { label: "Worker", cell: (row) => <Person id={row.hiredWorkerId} /> },
            { label: "Salary", numeric: true, cell: (row) => kes(row.salaryKES) },
            { label: "Status", cell: (row) => <Badge status={row.status} /> },
            { label: "Money", cell: (row) => <Badge status={row.paymentStatus} /> },
            { label: "Posted", cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
          ]}
        />
        <LoadMore shown={data.rows.length} limit={shown} onMore={() => setShown(shown + PAGE)} />
      </Card>
    </>
  );
}
