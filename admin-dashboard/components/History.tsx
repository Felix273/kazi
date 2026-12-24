"use client";

import React from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, words } from "@/lib/format";
import { Row, Rows, useRows } from "@/lib/useRows";
import { ActionButton } from "@/components/ActionButton";
import { Card, ErrorNote } from "@/components/ui";

const detailText = (details: Record<string, unknown> | null) =>
  Object.entries(details || {})
    .filter(([, value]) => value !== null && value !== "" && typeof value !== "object")
    .map(([key, value]) => `${words(key.replace(/([A-Z])/g, " $1").toLowerCase())}: ${value}`)
    .join(" · ");

export function HistoryList({ data, empty = "Nothing yet." }: { data: Rows; empty?: string }) {
  if (data.error) return <ErrorNote>{data.error}</ErrorNote>;
  if (data.loading) return <p className="text-sm text-slate-600">Loading…</p>;
  if (data.rows.length === 0) return <p className="text-sm text-slate-600">{empty}</p>;
  return (
    <ol className="space-y-3">
      {data.rows.map((entry: Row) => (
        <li key={entry.id} className="text-sm border-l-2 border-slate-200 pl-3">
          <p className="font-medium text-slate-900">{words(entry.action)}</p>
          {entry.reason && <p className="text-slate-800 whitespace-pre-wrap break-words">{entry.reason}</p>}
          {entry.details && <p className="text-slate-600 break-words">{detailText(entry.details)}</p>}
          <p className="text-slate-600">
            {entry.actorEmail || entry.actorId}, {dateTime(entry.createdAt)}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** What staff did about one user, job, payment or dispute, with a place for notes. */
export function History({ type, id }: { type: "user" | "job" | "transaction" | "dispute"; id: string }) {
  const data = useRows(`history:${id}`, () =>
    query(collection(db, "adminAudit"), where("targetId", "==", id), orderBy("createdAt", "desc"), limit(50))
  );
  return (
    <Card
      title="Staff history"
      description="Only the team can see this."
      action={
        <ActionButton
          label="Add note"
          title="Add a note"
          description="Notes cannot be edited or deleted later."
          confirm="Save note"
          action="adminAddNote"
          data={{ targetType: type, targetId: id }}
          fields={[{ name: "note", label: "Note", type: "textarea" }]}
        />
      }
    >
      <HistoryList data={data} />
    </Card>
  );
}
