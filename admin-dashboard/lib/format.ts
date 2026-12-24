import type { Row } from "@/lib/useRows";

export function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  const maybe = value as { toDate?: () => Date };
  if (typeof maybe.toDate === "function") return maybe.toDate();
  const date = new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const kes = (value: unknown) =>
  `KES ${(typeof value === "number" ? value : 0).toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;

export function dateTime(value: unknown) {
  const date = toDate(value);
  return date
    ? date.toLocaleString("en-KE", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Africa/Nairobi",
      })
    : "—";
}

export function ago(value: unknown, now = Date.now()) {
  const date = toDate(value);
  if (!date) return "—";
  const minutes = Math.max(0, Math.round((now - date.getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
  const days = Math.round(minutes / 60 / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** "payment_released" to "Payment released". */
export function words(value: unknown) {
  const text = String(value || "").replace(/_/g, " ");
  return text ? text[0].toUpperCase() + text.slice(1) : "—";
}

export function isDemo(payment: Row) {
  return payment.isDemo === true || /^(MOCK|DEMO)-/.test(String(payment.mpesaReceiptNumber || ""));
}

export const sum = <T,>(items: T[], pick: (item: T) => unknown) =>
  items.reduce((total, item) => total + (Number(pick(item)) || 0), 0);

export function downloadCsv(name: string, header: string[], rows: unknown[][]) {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    // Stops spreadsheets from running text that people typed as a formula.
    const safe = typeof value !== "number" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const body = [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + body], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `kazi-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
