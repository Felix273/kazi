"use client";

import React, { useState } from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, toDate } from "@/lib/format";
import { useRows } from "@/lib/useRows";
import { Badge, Card, ErrorNote, Facts, LoadMore, PageHeader, Photo, Tabs } from "@/components/ui";
import { Person } from "@/components/people";
import { ActionButton } from "@/components/ActionButton";
import { useQueues } from "@/context/QueueContext";

type Status = "pending" | "verified" | "rejected";

export default function VerificationsPage() {
  const { verifications } = useQueues();
  const [status, setStatus] = useState<Status>("pending");
  const [shown, setShown] = useState(20);
  const past = useRows(`ids:${status}:${shown}`, () =>
    status === "pending"
      ? null
      : query(
          collection(db, "identityVerifications"),
          where("status", "==", status),
          orderBy("submittedAt", "desc"),
          limit(shown)
        )
  );
  const data = status === "pending" ? verifications : past;
  const time = (value: unknown) => toDate(value)?.getTime() || 0;
  const rows =
    status === "pending"
      ? [...data.rows].sort((a, b) => time(a.submittedAt) - time(b.submittedAt))
      : data.rows;

  return (
    <>
      <PageHeader
        title="ID checks"
        description="Compare the photo with the name and number before you approve. Approving gives the person the Verified badge that employers see."
      />
      <Tabs
        label="Status"
        value={status}
        onChange={(value) => {
          setStatus(value);
          setShown(20);
        }}
        options={[
          { value: "pending", label: "Waiting", count: verifications.rows.length },
          { value: "verified", label: "Approved" },
          { value: "rejected", label: "Rejected" },
        ]}
      />
      {data.error && <ErrorNote>{data.error}</ErrorNote>}
      {data.loading && <p className="text-sm text-slate-600">Loading…</p>}
      {!data.loading && !data.error && rows.length === 0 && (
        <Card>
          <p className="text-sm text-slate-600 text-center py-4">
            {status === "pending" ? "No IDs are waiting." : "None yet."}
          </p>
        </Card>
      )}
      <div className="grid md:grid-cols-2 gap-5">
        {rows.map((row) => (
          <Card key={row.id}>
            <div className="space-y-4">
              <Photo url={row.idPhotoUrl} alt="Submitted ID" />
              <Facts
                items={[
                  ["Name on profile", <Person key="p" id={row.id} />],
                  ["ID number", <span key="n" className="font-mono">{row.idNumber}</span>],
                  ["Sent", dateTime(row.submittedAt)],
                  ["Status", <Badge key="s" status={row.status} />],
                  ...(row.rejectionReason && row.status === "rejected"
                    ? ([["Reason", row.rejectionReason]] as [string, React.ReactNode][])
                    : []),
                ]}
              />
              <div className="flex gap-2">
                {row.status !== "verified" && (
                  <ActionButton
                    kind="primary"
                    label="Approve"
                    title="Approve this ID?"
                    description="The person gets the Verified badge and a notification."
                    confirm="Approve"
                    action="reviewUserVerification"
                    data={{ userId: row.id, approved: true }}
                  />
                )}
                {row.status !== "rejected" && (
                  <ActionButton
                    kind="danger"
                    label={row.status === "verified" ? "Withdraw approval" : "Reject"}
                    title={row.status === "verified" ? "Withdraw the Verified badge?" : "Reject this ID?"}
                    description="The person can send a new photo."
                    confirm={row.status === "verified" ? "Withdraw" : "Reject"}
                    action="reviewUserVerification"
                    data={{ userId: row.id, approved: false }}
                    fields={[
                      {
                        name: "rejectionReason",
                        label: "Reason",
                        type: "textarea",
                        hint: "The person sees this, so say what to fix.",
                      },
                    ]}
                  />
                )}
              </div>
            </div>
          </Card>
        ))}
      </div>
      {status !== "pending" && (
        <LoadMore shown={rows.length} limit={shown} onMore={() => setShown(shown + 20)} />
      )}
    </>
  );
}
