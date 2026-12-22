"use client";

import React, { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, kes, words } from "@/lib/format";
import { useRow } from "@/lib/useRow";
import { Row, useRows } from "@/lib/useRows";
import { Badge, Card, DataTable, ErrorNote, Facts, PageHeader } from "@/components/ui";
import { Person } from "@/components/people";
import { JobCheckIns, JobPayments, MapLink } from "@/components/JobParts";
import { ActionButton, reasonField } from "@/components/ActionButton";
import { History } from "@/components/History";

function JobDetail() {
  const id = useSearchParams().get("id") || "";
  const { row: job, loading, error } = useRow(id ? `jobs/${id}` : null);
  const { row: pin } = useRow(id ? `jobLocations/${id}` : null);
  const applications = useRows(`job-applications:${id}`, () =>
    id ? query(collection(db, "applications"), where("jobId", "==", id), orderBy("appliedAt", "desc"), limit(100)) : null
  );
  const disputes = useRows(`job-disputes:${id}`, () =>
    id ? query(collection(db, "disputes"), where("jobId", "==", id)) : null
  );
  const back = { href: "/jobs", label: "Jobs" };

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (loading) return <p className="text-sm text-slate-600">Loading…</p>;
  if (!job) return <PageHeader title="Job not found" back={back} />;

  const openDispute = disputes.rows.find((row) => row.status !== "resolved");
  const isHired = job.status === "hired";
  return (
    <>
      <PageHeader title={job.title || "Job"} back={back}>
        {!openDispute && isHired && job.paymentStatus === "escrowed" && (
          <ActionButton
            label="Pay the worker"
            title={`Pay ${kes(job.workerEarnsKES)} to the worker?`}
            description="For finished work when check-out failed. It completes the job and cannot be undone."
            confirm="Pay the worker"
            action="adminReleaseJobPayment"
            data={{ jobId: id }}
            fields={[reasonField("How you know the work was done.")]}
          />
        )}
        {!openDispute && (job.status === "open" || isHired) && (
          <ActionButton
            kind="danger"
            label="Cancel job"
            title="Cancel this job?"
            description={
              isHired
                ? `The worker is not paid, and a refund of ${kes(job.employerPaysKES)} is added to the refund queue for you to send.`
                : "It disappears from the app and applicants are declined."
            }
            confirm="Cancel job"
            action="adminCancelJob"
            data={{ jobId: id }}
            fields={[reasonField("The employer and any hired worker see this.")]}
          />
        )}
      </PageHeader>
      {openDispute && (
        <p className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-sm">
          This job has an open dispute, so its money is decided there.{" "}
          <Link className="font-medium underline" href={`/disputes/detail?id=${encodeURIComponent(openDispute.id)}`}>
            Review the dispute
          </Link>
        </p>
      )}
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <Card title="Job">
          <Facts
            items={[
              ["Status", <Badge key="s" status={job.status} />],
              ...(isHired ? ([["Work", words(job.workStatus || "not started")]] as [string, React.ReactNode][]) : []),
              ["Employer", <Person key="e" id={job.employerId} />],
              ["Worker", <Person key="w" id={job.hiredWorkerId} />],
              ["Category", job.category],
              ["Neighbourhood", job.neighborhood],
              ["Exact place", <MapLink key="m" point={pin?.location}>Open map</MapLink>],
              ["Starts", dateTime(job.startDate)],
              ["Posted", dateTime(job.createdAt)],
              ["Boost", job.isBoosted ? `${job.boostTier}, until ${dateTime(job.boostExpiresAt)}` : "None"],
              ["Job ID", <span key="i" className="font-mono text-xs">{id}</span>],
            ]}
          />
          <p className="mt-4 text-sm whitespace-pre-wrap break-words">{job.description}</p>
        </Card>
        <div className="space-y-6">
          <Card title="Money">
            <Facts
              items={[
                ["Where it is", <Badge key="p" status={job.paymentStatus} />],
                ["Salary", kes(job.salaryKES)],
                ["Employer pays", kes(job.employerPaysKES)],
                ["Worker earns", kes(job.workerEarnsKES)],
                ["Kazi's fee", kes(job.platformFeeKES)],
              ]}
            />
          </Card>
          <History type="job" id={id} />
        </div>
      </div>
      <JobPayments jobId={id} />
      <JobCheckIns jobId={id} />
      <Card title="Applicants" flush>
        <DataTable<Row>
          data={applications}
          empty="Nobody has applied."
          columns={[
            { label: "Worker", cell: (row) => <Person id={row.workerId} /> },
            { label: "ID checked", cell: (row) => (row.isVerified ? "Yes" : "No") },
            { label: "Status", cell: (row) => <Badge status={row.status} /> },
            { label: "Applied", cell: (row) => dateTime(row.appliedAt) },
          ]}
        />
      </Card>
    </>
  );
}

export default function JobDetailPage() {
  return (
    <Suspense>
      <JobDetail />
    </Suspense>
  );
}
