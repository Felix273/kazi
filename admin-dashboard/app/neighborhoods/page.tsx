"use client";

import React, { useMemo, useState } from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { downloadCsv, kes, sum } from "@/lib/format";
import { useRows } from "@/lib/useRows";
import { Card, DataTable, ExportButton, PageHeader, Tabs } from "@/components/ui";

const MAX_ROWS = 5000;

export default function NeighborhoodsPage() {
  const [days, setDays] = useState<"30" | "90" | "365">("90");
  const since = useMemo(() => new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000), [days]);
  const data = useRows(`neighborhoods:${days}`, () =>
    query(collection(db, "jobs"), where("createdAt", ">=", since), orderBy("createdAt", "desc"), limit(MAX_ROWS))
  );

  const groups: Record<string, typeof data.rows> = {};
  data.rows.forEach((job) => {
    const name = job.neighborhood || "Not given";
    (groups[name] = groups[name] || []).push(job);
  });
  const rows = Object.keys(groups)
    .map((name) => {
      const jobs = groups[name];
      const hired = jobs.filter((job) => job.hiredWorkerId).length;
      return {
        id: name,
        jobs: jobs.length,
        open: jobs.filter((job) => job.status === "open").length,
        completed: jobs.filter((job) => job.status === "completed").length,
        hiredShare: Math.round((hired / jobs.length) * 100),
        salary: sum(jobs, (job) => job.salaryKES) / jobs.length,
      };
    })
    .sort((a, b) => b.jobs - a.jobs);
  const most = rows[0]?.jobs || 1;

  return (
    <>
      <PageHeader title="Neighbourhoods" description="Where jobs are posted, and where they get filled.">
        <ExportButton
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsv(
              "neighbourhoods",
              ["Neighbourhood", "Jobs posted", "Open now", "Completed", "Hired %", "Average salary KES"],
              rows.map((row) => [row.id, row.jobs, row.open, row.completed, row.hiredShare, Math.round(row.salary)])
            )
          }
        />
      </PageHeader>
      <Tabs
        label="Period"
        value={days}
        onChange={setDays}
        options={[
          { value: "30", label: "30 days" },
          { value: "90", label: "90 days" },
          { value: "365", label: "12 months" },
        ]}
      />
      <Card flush>
        <DataTable
          data={data}
          rows={rows}
          empty="No jobs were posted in this period."
          columns={[
            { label: "Neighbourhood", cell: (row) => <span className="font-medium">{row.id}</span> },
            {
              label: "Jobs posted",
              cell: (row) => (
                <div className="flex items-center gap-2 min-w-[10rem]">
                  <div className="h-3 rounded-r bg-emerald-600" style={{ width: `${(row.jobs / most) * 75}%` }} aria-hidden />
                  <span className="tabular-nums">{row.jobs}</span>
                </div>
              ),
            },
            { label: "Open now", numeric: true, cell: (row) => row.open },
            { label: "Completed", numeric: true, cell: (row) => row.completed },
            { label: "Hired", numeric: true, cell: (row) => `${row.hiredShare}%` },
            { label: "Average salary", numeric: true, cell: (row) => kes(Math.round(row.salary)) },
          ]}
        />
      </Card>
      {data.rows.length === MAX_ROWS && (
        <p className="text-sm text-slate-600">Only the newest {MAX_ROWS.toLocaleString()} jobs are counted.</p>
      )}
    </>
  );
}
