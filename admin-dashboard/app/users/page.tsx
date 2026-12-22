"use client";

import React, { useState } from "react";
import { collection, documentId, endAt, getDocs, limit, orderBy, query, startAt, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, downloadCsv, words } from "@/lib/format";
import { Row, describeError, useRows } from "@/lib/useRows";
import { Badge, Card, DataTable, ErrorNote, ExportButton, LoadMore, PageHeader, Tabs, buttonClass, inputClass } from "@/components/ui";
import { Person } from "@/components/people";

const PAGE = 50;

/** Looks through everyone, not only the people on screen. */
async function findUsers(text: string): Promise<Row[]> {
  const users = collection(db, "users");
  const digits = text.replace(/\D/g, "");
  const local = digits.replace(/^(254|0)/, "");
  const name = text[0].toUpperCase() + text.slice(1);
  const queries = [
    query(users, where("email", "==", text.toLowerCase())),
    query(users, orderBy("name"), startAt(name), endAt(name + "\uf8ff"), limit(25)),
  ];
  if (local.length === 9) queries.push(query(users, where("phone", "in", [`+254${local}`, `254${local}`, `0${local}`])));
  if (!text.includes("/")) queries.push(query(users, where(documentId(), "==", text)));
  const results = await Promise.all(queries.map((item) => getDocs(item)));
  const found: Record<string, Row> = {};
  results.forEach((result) => result.docs.forEach((item) => (found[item.id] = { ...item.data(), id: item.id })));
  return Object.values(found);
}

export default function UsersPage() {
  const [role, setRole] = useState<"" | "jobseeker" | "employer">("");
  const [shown, setShown] = useState(PAGE);
  const [text, setText] = useState("");
  const [found, setFound] = useState<{ text: string; rows: Row[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = useRows(`users:${role}:${shown}`, () => {
    const users = collection(db, "users");
    return role
      ? query(users, where("role", "==", role), orderBy("createdAt", "desc"), limit(shown))
      : query(users, orderBy("createdAt", "desc"), limit(shown));
  });
  const rows = found ? found.rows : data.rows;

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const wanted = text.trim();
    setError(null);
    if (!wanted) return setFound(null);
    setSearching(true);
    try {
      setFound({ text: wanted, rows: await findUsers(wanted) });
    } catch (failure) {
      setError(describeError(failure as Error));
    } finally {
      setSearching(false);
    }
  };

  return (
    <>
      <PageHeader title="Users" description="Everyone with a Kazi profile, newest first.">
        <ExportButton
          disabled={rows.length === 0}
          onClick={() =>
            downloadCsv(
              "users",
              ["Name", "Role", "Phone", "Email", "Neighbourhood", "ID status", "Rating", "Jobs completed", "Suspended", "Joined", "User ID"],
              rows.map((row) => [
                row.name,
                row.role,
                row.phone,
                row.email,
                row.neighborhood,
                row.verificationStatus,
                row.averageRating,
                row.totalJobsCompleted,
                row.isSuspended ? "yes" : "no",
                dateTime(row.createdAt),
                row.id,
              ])
            )
          }
        />
      </PageHeader>
      <form onSubmit={search} role="search" className="flex flex-wrap items-end gap-2">
        <label className="text-sm font-medium text-slate-800 w-full sm:w-80">
          Find someone
          <input
            className={`${inputClass} mt-1`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Start of name, phone, email or ID"
          />
        </label>
        <button className={buttonClass("primary")} disabled={searching}>
          {searching ? "Searching…" : "Search"}
        </button>
        {found && (
          <button
            type="button"
            className={buttonClass()}
            onClick={() => {
              setFound(null);
              setText("");
            }}
          >
            Show everyone
          </button>
        )}
      </form>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!found && (
        <Tabs
          label="Role"
          value={role}
          onChange={(value) => {
            setRole(value);
            setShown(PAGE);
          }}
          options={[
            { value: "", label: "Everyone" },
            { value: "jobseeker", label: "Job seekers" },
            { value: "employer", label: "Employers" },
          ]}
        />
      )}
      <Card flush>
        <DataTable<Row>
          data={found ? { rows, loading: false, error: null } : data}
          rows={rows}
          empty={found ? `Nobody matches "${found.text}".` : "No users yet."}
          columns={[
            {
              label: "Name",
              cell: (row) => (
                <>
                  <Person id={row.id} />
                  <p className="text-slate-600">{row.phone || row.email}</p>
                </>
              ),
            },
            { label: "Role", cell: (row) => (row.role === "jobseeker" ? "Job seeker" : words(row.role)) },
            { label: "Neighbourhood", cell: (row) => row.neighborhood || "—" },
            {
              label: "ID",
              cell: (row) => (
                <div className="flex flex-wrap gap-1">
                  <Badge status={row.verificationStatus || "not_submitted"} />
                  {row.isSuspended && <Badge status="suspended" />}
                </div>
              ),
            },
            { label: "Rating", numeric: true, cell: (row) => (row.averageRating ? row.averageRating.toFixed(1) : "—") },
            { label: "Jobs done", numeric: true, cell: (row) => row.totalJobsCompleted || 0 },
            { label: "Joined", cell: (row) => <span className="whitespace-nowrap">{dateTime(row.createdAt)}</span> },
          ]}
        />
        {!found && <LoadMore shown={data.rows.length} limit={shown} onMore={() => setShown(shown + PAGE)} />}
      </Card>
    </>
  );
}
