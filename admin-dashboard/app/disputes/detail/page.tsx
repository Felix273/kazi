"use client";

import React, { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { dateTime, kes, words } from "@/lib/format";
import { useRow } from "@/lib/useRow";
import { Badge, Card, ErrorNote, Facts, PageHeader, Photo, buttonClass, safeUrl } from "@/components/ui";
import { JobLink, Person } from "@/components/people";
import { JobCheckIns, JobPayments } from "@/components/JobParts";
import { ActionButton } from "@/components/ActionButton";
import { History } from "@/components/History";

interface Message {
  id: string;
  from: "employer" | "worker";
  text: string;
  imageUrl: string | null;
  sentAt: number | null;
}

function Conversation({ disputeId }: { disputeId: string }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await httpsCallable(functions, "adminGetConversation")({ disputeId });
      setMessages((result.data as { messages: Message[] }).messages);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Conversation" description="Private messages. Opening them is recorded in the staff history.">
      {error && <ErrorNote>{error}</ErrorNote>}
      {!messages ? (
        <button className={buttonClass()} onClick={load} disabled={busy}>
          {busy ? "Opening…" : "Open conversation"}
        </button>
      ) : messages.length === 0 ? (
        <p className="text-sm text-slate-600">They have not sent any messages.</p>
      ) : (
        <ol className="space-y-3 max-h-96 overflow-y-auto">
          {messages.map((message) => (
            <li key={message.id} className="text-sm">
              <p className="text-slate-600">
                {words(message.from)}, {dateTime(message.sentAt)}
              </p>
              {message.text && <p className="whitespace-pre-wrap break-words">{message.text}</p>}
              {safeUrl(message.imageUrl) && (
                <a className="text-emerald-800 underline" href={safeUrl(message.imageUrl)} target="_blank" rel="noopener noreferrer">
                  Open photo
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function DisputeDetail() {
  const id = useSearchParams().get("id") || "";
  const { row: dispute, loading, error } = useRow(id ? `disputes/${id}` : null);
  const { row: job } = useRow(dispute ? `jobs/${dispute.jobId}` : null);
  const back = { href: "/disputes", label: "Disputes" };

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (loading) return <p className="text-sm text-slate-600">Loading…</p>;
  if (!dispute) return <PageHeader title="Dispute not found" back={back} />;

  const isHeld = job?.paymentStatus === "frozen" || job?.paymentStatus === "escrowed";
  const isOpen = dispute.status !== "resolved";
  return (
    <>
      <PageHeader title={dispute.reasonLabel || dispute.reason || "Dispute"} back={back}>
        {isOpen && job && (
          <ActionButton
            kind="primary"
            label="Decide"
            title="Decide this dispute"
            description={
              isHeld
                ? `${kes(job.employerPaysKES)} is on hold. Your decision settles every open dispute on this job.`
                : "No money is on hold for this job, so this only records your decision."
            }
            confirm="Save decision"
            action="resolveDispute"
            data={isHeld ? { disputeId: id } : { disputeId: id, outcome: "continue_job" }}
            fields={[
              ...(isHeld
                ? [
                    {
                      name: "outcome",
                      label: "Decision",
                      type: "select" as const,
                      options: [
                        { value: "pay_worker", label: "Pay the worker and complete the job" },
                        { value: "refund_employer", label: "Refund the employer and cancel the job" },
                        { value: "continue_job", label: "Unfreeze the money and let the job continue" },
                      ],
                    },
                  ]
                : []),
              {
                name: "resolution",
                label: "Explanation",
                type: "textarea" as const,
                hint: "Both people receive this text.",
              },
            ]}
          />
        )}
      </PageHeader>
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <Card title="Case">
          <Facts
            items={[
              ["Status", <Badge key="s" status={dispute.status} />],
              ["Filed", dateTime(dispute.createdAt)],
              ["Filed by", <Person key="a" id={dispute.reporterId} />],
              ["Against", <Person key="b" id={dispute.reportedId} />],
              ["Job", <JobLink key="j" id={dispute.jobId}>{job?.title}</JobLink>],
              ["Money", <Badge key="m" status={job?.paymentStatus} />],
              ...(isOpen
                ? []
                : ([
                    ["Decision", words(dispute.outcome)],
                    ["Explanation", dispute.resolution],
                    ["Decided", dateTime(dispute.resolvedAt)],
                  ] as [string, React.ReactNode][])),
            ]}
          />
          <p className="mt-4 text-sm whitespace-pre-wrap break-words">
            {dispute.description || "No description was given."}
          </p>
        </Card>
        <Card title="Photos">
          {dispute.photoUrls?.length ? (
            <div className="grid sm:grid-cols-2 gap-3">
              {dispute.photoUrls.map((url: string, index: number) => (
                <Photo key={index} url={url} alt={`Evidence ${index + 1}`} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-600">No photos were sent.</p>
          )}
        </Card>
      </div>
      <JobCheckIns jobId={dispute.jobId} />
      <JobPayments jobId={dispute.jobId} />
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <Conversation disputeId={id} />
        <History type="dispute" id={id} />
      </div>
    </>
  );
}

export default function DisputeDetailPage() {
  return (
    <Suspense>
      <DisputeDetail />
    </Suspense>
  );
}
