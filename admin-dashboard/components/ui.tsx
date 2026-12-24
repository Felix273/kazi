"use client";

import React from "react";
import Link from "next/link";
import { AlertCircle, Download } from "lucide-react";
import type { Rows } from "@/lib/useRows";
import { words } from "@/lib/format";

export function PageHeader({
  title,
  description,
  back,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  back?: { href: string; label: string };
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-5">
      <div className="min-w-0">
        {back && (
          <Link href={back.href} className="text-sm text-emerald-800 hover:underline">
            ← {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-bold text-slate-900 break-words">{title}</h1>
        {description && <p className="text-slate-600 text-sm mt-1 max-w-2xl">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2 shrink-0">{children}</div>}
    </header>
  );
}

export function Card({
  title,
  description,
  action,
  children,
  flush = false,
}: {
  title?: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  flush?: boolean;
}) {
  return (
    <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
      {title && (
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
          <div>
            <h2 className="font-semibold text-slate-900">{title}</h2>
            {description && <p className="text-sm text-slate-600 mt-0.5">{description}</p>}
          </div>
          {action}
        </div>
      )}
      <div className={flush ? "" : `px-5 pb-5 ${title ? "" : "pt-5"}`}>{children}</div>
    </section>
  );
}

const TONES = {
  green: "bg-emerald-50 text-emerald-900 border-emerald-200",
  amber: "bg-amber-50 text-amber-900 border-amber-300",
  red: "bg-rose-50 text-rose-900 border-rose-200",
  blue: "bg-blue-50 text-blue-900 border-blue-200",
  grey: "bg-slate-100 text-slate-700 border-slate-200",
};

const STATUS: Record<string, [keyof typeof TONES, string?]> = {
  open: ["blue"],
  payment_pending: ["amber", "Paying"],
  hired: ["blue"],
  in_progress: ["blue"],
  completed: ["green"],
  two_step_on: ["green", "On"],
  two_step_missing: ["amber", "Not set up"],
  accepted: ["green"],
  cancelled: ["grey"],
  declined: ["grey"],
  pending: ["amber"],
  processing: ["amber", "Sending"],
  escrowed: ["blue", "Held by Kazi"],
  frozen: ["amber", "Frozen by dispute"],
  released: ["green", "Paid to worker"],
  needs_review: ["red"],
  withdrawn: ["grey", "Worker withdrew"],
  refunded: ["grey"],
  closed: ["grey", "No refund needed"],
  failed: ["grey"],
  not_started: ["grey", "Not paid"],
  verified: ["green"],
  approved: ["green"],
  rejected: ["red"],
  not_submitted: ["grey", "No ID sent"],
  resolved: ["green"],
  investigating: ["amber"],
  suspended: ["red"],
  demo: ["grey", "Demo"],
};

export function Badge({ status }: { status?: string }) {
  if (!status) return <span className="text-slate-500">—</span>;
  const [tone, label] = STATUS[status] || ["grey"];
  return (
    <span
      className={`inline-block whitespace-nowrap px-2 py-0.5 rounded-full text-xs font-medium border ${TONES[tone]}`}
    >
      {label || words(status)}
    </span>
  );
}

export const buttonClass = (kind: "primary" | "danger" | "plain" = "plain") =>
  `inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed ${
    kind === "primary"
      ? "bg-emerald-700 text-white hover:bg-emerald-800"
      : kind === "danger"
        ? "bg-white text-rose-800 border border-rose-300 hover:bg-rose-50"
        : "bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
  }`;

export const inputClass =
  "w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-700 focus:border-emerald-700";

export function Tabs<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; count?: number }[];
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button
          key={option.value}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`px-3 py-1.5 rounded-lg text-sm font-medium border ${
            value === option.value
              ? "bg-slate-900 text-white border-slate-900"
              : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
          }`}
        >
          {option.label}
          {option.count ? ` (${option.count})` : ""}
        </button>
      ))}
    </div>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="flex gap-2 p-3 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-900"
    >
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
      <span>{children}</span>
    </div>
  );
}

export interface Column<T> {
  label: string;
  cell: (row: T) => React.ReactNode;
  numeric?: boolean;
}

/** A table that says clearly when it is loading, empty or broken. */
export function DataTable<T extends { id: string }>({
  data,
  rows = data.rows as unknown as T[],
  columns,
  empty,
}: {
  data: Pick<Rows, "loading" | "error"> & { rows: unknown[] };
  rows?: T[];
  columns: Column<T>[];
  empty: string;
}) {
  if (data.error) {
    return (
      <div className="p-5">
        <ErrorNote>{data.error}</ErrorNote>
      </div>
    );
  }
  if (data.loading) return <p className="p-8 text-center text-sm text-slate-600">Loading…</p>;
  if (rows.length === 0) return <p className="p-8 text-center text-sm text-slate-600">{empty}</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="bg-slate-50 border-y border-slate-200 text-slate-600">
            {columns.map((column, index) => (
              <th
                key={index}
                scope="col"
                className={`py-2.5 px-4 font-medium whitespace-nowrap ${column.numeric ? "text-right" : ""}`}
              >
                {column.label || <span className="sr-only">Actions</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.id} className="align-top">
              {columns.map((column, index) => (
                <td
                  key={index}
                  className={`py-3 px-4 ${column.numeric ? "text-right tabular-nums whitespace-nowrap" : ""}`}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LoadMore({ shown, limit, onMore }: { shown: number; limit: number; onMore: () => void }) {
  if (shown < limit) return null;
  return (
    <div className="p-4 text-center border-t border-slate-100">
      <button className={buttonClass()} onClick={onMore}>
        Load more
      </button>
    </div>
  );
}

export function ExportButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button className={buttonClass()} onClick={onClick} disabled={disabled}>
      <Download className="w-4 h-4" aria-hidden /> Export CSV
    </button>
  );
}

export function Facts({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
      {items.map(([label, value]) => (
        <React.Fragment key={label}>
          <dt className="text-slate-600">{label}</dt>
          <dd className="text-slate-900 break-words min-w-0">{value ?? "—"}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

export function Stat({ label, value, note }: { label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="bg-white p-5 rounded-xl border border-slate-200">
      <p className="text-sm text-slate-600">{label}</p>
      <p className="text-2xl font-semibold text-slate-900 mt-1">{value}</p>
      {note && <p className="text-sm text-slate-600 mt-1">{note}</p>}
    </div>
  );
}

/** Only links that really are web addresses, since people supply these. */
export const safeUrl = (url: unknown) =>
  typeof url === "string" && /^https?:\/\//i.test(url) ? url : undefined;

export function Photo({ url, alt }: { url: unknown; alt: string }) {
  const safe = safeUrl(url);
  if (!safe) return <p className="text-sm text-slate-600">No photo.</p>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className="block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={safe}
        alt={alt}
        className="w-full h-48 object-contain bg-slate-100 rounded-lg border border-slate-200"
      />
      <span className="text-sm text-emerald-800 underline">Open full size</span>
    </a>
  );
}
