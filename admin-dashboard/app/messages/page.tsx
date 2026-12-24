"use client";

import React, { useState } from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { dateTime } from "@/lib/format";
import { Row, useRows } from "@/lib/useRows";
import { Card, DataTable, ErrorNote, PageHeader, buttonClass, inputClass } from "@/components/ui";

const AUDIENCES: Record<string, string> = {
  all: "Everyone",
  jobseekers: "Job seekers",
  employers: "Employers",
};

export default function MessagesPage() {
  const empty = { title: "", body: "", audience: "all", isPromotion: false };
  const [form, setForm] = useState(empty);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const sent = useRows("broadcasts", () =>
    query(collection(db, "adminAudit"), where("action", "==", "broadcast_sent"), orderBy("createdAt", "desc"), limit(20))
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setResult(null);
    setError(null);
    if (!checking) return setChecking(true);
    setBusy(true);
    try {
      const response = await httpsCallable(functions, "adminSendMessage", { timeout: 540000 })(form);
      const { recipients, delivered } = response.data as { recipients: number; delivered: number };
      setResult(`Sent for ${recipients} people. ${delivered} phones accepted it.`);
      setForm(empty);
    } catch (failure) {
      setError(
        `${(failure as Error).message} Some people may already have received it, so check below before you send it again.`
      );
    } finally {
      setBusy(false);
      setChecking(false);
    }
  };
  const lock = checking || busy;

  return (
    <>
      <PageHeader
        title="Messages"
        description="Send a push notification to many people at once. To write to one person, open their profile."
      />
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <Card title="New message">
          <form onSubmit={submit} className="space-y-4">
            <fieldset disabled={lock} className="space-y-4">
              <label className="block text-sm font-medium text-slate-800">
                Who gets it
                <select
                  className={`${inputClass} mt-1`}
                  value={form.audience}
                  onChange={(event) => setForm({ ...form, audience: event.target.value })}
                >
                  {Object.entries(AUDIENCES).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-slate-800">
                Title
                <input
                  className={`${inputClass} mt-1`}
                  required
                  minLength={3}
                  maxLength={80}
                  value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })}
                />
              </label>
              <label className="block text-sm font-medium text-slate-800">
                Message
                <textarea
                  className={`${inputClass} mt-1`}
                  required
                  rows={4}
                  minLength={3}
                  maxLength={500}
                  value={form.body}
                  onChange={(event) => setForm({ ...form, body: event.target.value })}
                />
              </label>
              <label className="flex gap-2 text-sm text-slate-800">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.isPromotion}
                  onChange={(event) => setForm({ ...form, isPromotion: event.target.checked })}
                />
                <span>
                  This is a promotion. It only goes to people who switched promotions on in the app.
                </span>
              </label>
            </fieldset>
            {checking && (
              <p className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm">
                Send this to <strong>{AUDIENCES[form.audience].toLowerCase()}</strong>? It cannot be taken back.
              </p>
            )}
            {error && <ErrorNote>{error}</ErrorNote>}
            {result && (
              <p role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm">
                {result}
              </p>
            )}
            <div className="flex gap-2">
              <button className={buttonClass("primary")} disabled={busy}>
                {busy ? "Sending…" : checking ? "Yes, send it" : "Review and send"}
              </button>
              {checking && !busy && (
                <button type="button" className={buttonClass()} onClick={() => setChecking(false)}>
                  Keep editing
                </button>
              )}
            </div>
          </form>
        </Card>
        <Card title="Sent before" flush>
          <DataTable<Row>
            data={sent}
            empty="Nothing sent yet."
            columns={[
              { label: "Sent", cell: (row) => dateTime(row.createdAt) },
              { label: "To", cell: (row) => AUDIENCES[row.targetId] || row.targetId },
              {
                label: "Message",
                cell: (row) => (
                  <>
                    <p className="font-medium">{row.details?.title}</p>
                    <p className="text-slate-700">{row.details?.body}</p>
                  </>
                ),
              },
            ]}
          />
        </Card>
      </div>
    </>
  );
}
