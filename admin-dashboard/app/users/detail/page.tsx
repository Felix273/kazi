"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, kes, words } from "@/lib/format";
import { useRow } from "@/lib/useRow";
import { Row, useRows } from "@/lib/useRows";
import { Badge, Card, DataTable, ErrorNote, Facts, PageHeader, Tabs } from "@/components/ui";
import { JobLink } from "@/components/people";
import { PaymentTable } from "@/components/PaymentTable";
import { ReviewTable } from "@/components/ReviewTable";
import { ActionButton, reasonField } from "@/components/ActionButton";
import { History } from "@/components/History";

type Tab = "jobs" | "applications" | "payments" | "reviews" | "disputes";

/** Each tab's collection, the field that names this user, and the date to sort by. */
const SOURCES: Record<Tab, [string, string, string]> = {
  jobs: ["jobs", "employerId", "createdAt"],
  applications: ["applications", "workerId", "appliedAt"],
  payments: ["transactions", "userId", "createdAt"],
  reviews: ["ratings", "revieweeId", "createdAt"],
  disputes: ["disputes", "reporterId", "createdAt"],
};

function Activity({ id, isEmployer }: { id: string; isEmployer: boolean }) {
  const [tab, setTab] = useState<Tab>(isEmployer ? "jobs" : "applications");
  const load = (name: string, field: string, date: string) =>
    query(collection(db, name), where(field, "==", id), orderBy(date, "desc"), limit(50));
  const data = useRows(`user:${id}:${tab}`, () => load(...SOURCES[tab]));
  const against = useRows(`user:${id}:${tab}:against`, () =>
    tab === "disputes" ? load("disputes", "reportedId", "createdAt") : null
  );

  return (
    <Card title="Activity" description="The latest 50 of each." flush>
      <div className="px-5 pb-4">
        <Tabs
          label="Activity to show"
          value={tab}
          onChange={setTab}
          options={[
            { value: "jobs", label: "Jobs posted" },
            { value: "applications", label: "Applications" },
            { value: "payments", label: "Payments" },
            { value: "reviews", label: "Reviews received" },
            { value: "disputes", label: "Disputes" },
          ]}
        />
      </div>
      {tab === "payments" && <PaymentTable data={data} empty="No payments." />}
      {tab === "reviews" && <ReviewTable data={data} empty="No reviews." />}
      {tab === "jobs" && (
        <DataTable<Row>
          data={data}
          empty="No jobs posted."
          columns={[
            { label: "Job", cell: (row) => <JobLink id={row.id}>{row.title}</JobLink> },
            { label: "Salary", numeric: true, cell: (row) => kes(row.salaryKES) },
            { label: "Status", cell: (row) => <Badge status={row.status} /> },
            { label: "Posted", cell: (row) => dateTime(row.createdAt) },
          ]}
        />
      )}
      {tab === "applications" && (
        <DataTable<Row>
          data={data}
          empty="No applications."
          columns={[
            { label: "Job", cell: (row) => <JobLink id={row.jobId}>{row.jobTitle}</JobLink> },
            { label: "Status", cell: (row) => <Badge status={row.status} /> },
            { label: "Applied", cell: (row) => dateTime(row.appliedAt) },
          ]}
        />
      )}
      {tab === "disputes" && (
        <DataTable<Row>
          data={{
            rows: [],
            loading: data.loading || against.loading,
            error: data.error || against.error,
          }}
          rows={[...data.rows, ...against.rows]}
          empty="No disputes."
          columns={[
            {
              label: "Dispute",
              cell: (row) => (
                <Link
                  className="text-emerald-800 font-medium hover:underline"
                  href={`/disputes/detail?id=${encodeURIComponent(row.id)}`}
                >
                  {row.reasonLabel || row.reason}
                </Link>
              ),
            },
            { label: "Side", cell: (row) => (row.reporterId === id ? "Filed by this person" : "Against this person") },
            { label: "Status", cell: (row) => <Badge status={row.status} /> },
            { label: "Filed", cell: (row) => dateTime(row.createdAt) },
          ]}
        />
      )}
    </Card>
  );
}

function UserDetail() {
  const id = useSearchParams().get("id") || "";
  const { row: user, loading, error } = useRow(id ? `users/${id}` : null);
  const { row: wallet } = useRow(id ? `wallets/${id}` : null);
  const back = { href: "/users", label: "Users" };

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (loading) return <p className="text-sm text-slate-600">Loading…</p>;
  if (!id) return <PageHeader title="User not found" back={back} />;

  return (
    <>
      <PageHeader
        title={user ? user.name || "No name" : "Deleted account"}
        description={user ? undefined : "The profile is gone. Payments and history are kept."}
        back={back}
      >
        {user && (
          <>
            <ActionButton
              label="Send message"
              title={`Message ${user.name || "this person"}`}
              description="Arrives as a push notification. They cannot reply to it, and it does not arrive if notifications are off."
              confirm="Send"
              action="adminSendMessage"
              data={{ userId: id }}
              fields={[
                { name: "title", label: "Title", initial: "Message from Kazi" },
                { name: "body", label: "Message", type: "textarea" },
              ]}
            />
            {user.isSuspended ? (
              <ActionButton
                kind="primary"
                label="Lift suspension"
                title="Lift this suspension?"
                description="The person can sign in again straight away."
                confirm="Lift suspension"
                action="adminSetUserSuspended"
                data={{ userId: id, suspended: false }}
                fields={[reasonField("Only the team sees this.")]}
              />
            ) : (
              <ActionButton
                kind="danger"
                label="Suspend"
                title="Suspend this account?"
                description="Withdrawals stop now, and new sign-ins are blocked. A phone that is already signed in can keep working for up to an hour. Open jobs stay up until you cancel them."
                confirm="Suspend account"
                action="adminSetUserSuspended"
                data={{ userId: id, suspended: true }}
                fields={[reasonField("Only the team sees this.")]}
              />
            )}
          </>
        )}
      </PageHeader>
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        {user && (
          <Card title="Profile">
            <Facts
              items={[
                ...(user.isSuspended
                  ? ([["Account", <Badge key="x" status="suspended" />]] as [string, React.ReactNode][])
                  : []),
                ["Role", user.role === "jobseeker" ? "Job seeker" : words(user.role)],
                ["Phone", user.phone],
                ["Email", user.email],
                ["Neighbourhood", user.neighborhood],
                ["Skills", user.skills?.length ? user.skills.join(", ") : "—"],
                [
                  "ID",
                  <span key="v" className="flex flex-wrap gap-2 items-center">
                    <Badge status={user.verificationStatus || "not_submitted"} />
                    {user.verificationStatus === "pending" && (
                      <Link className="text-emerald-800 hover:underline" href="/verifications">
                        Check it
                      </Link>
                    )}
                  </span>,
                ],
                ["Rating", user.averageRating ? `${user.averageRating.toFixed(1)} from ${user.ratingCount || 0}` : "None yet"],
                ["Jobs done", user.totalJobsCompleted || 0],
                ["Joined", dateTime(user.createdAt)],
                ["User ID", <span key="i" className="font-mono text-xs">{id}</span>],
              ]}
            />
          </Card>
        )}
        <div className="space-y-6">
          <Card title="Wallet">
            {wallet ? (
              <Facts
                items={[
                  ["Balance", kes(wallet.balanceKES)],
                  ["Being withdrawn", kes(wallet.pendingWithdrawal)],
                  ["Earned in total", kes(wallet.totalEarnedKES)],
                  ["Withdrawn in total", kes(wallet.totalWithdrawnKES)],
                ]}
              />
            ) : (
              <p className="text-sm text-slate-600">No wallet yet. It is created with the first earning.</p>
            )}
          </Card>
          <History type="user" id={id} />
        </div>
      </div>
      <Activity key={id} id={id} isEmployer={user?.role === "employer"} />
    </>
  );
}

export default function UserDetailPage() {
  return (
    <Suspense>
      <UserDetail />
    </Suspense>
  );
}
