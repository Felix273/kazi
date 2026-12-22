"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { collection, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Row, Rows, useRows } from "@/lib/useRows";
import { toDate } from "@/lib/format";

/** Safaricom normally answers within minutes. The server enforces the same wait. */
export const WITHDRAWAL_WAIT_MS = 30 * 60 * 1000;

export function isStuck(withdrawal: Row, now: number) {
  const created = toDate(withdrawal.createdAt);
  return created !== null && now - created.getTime() > WITHDRAWAL_WAIT_MS;
}

interface Queues {
  verifications: Rows;
  disputes: Rows;
  refunds: Rows;
  reviews: Rows;
  withdrawals: Rows;
  alerts: Rows;
  now: number;
}

const QueueContext = createContext<Queues | null>(null);

/** Work that is waiting for a person. Shared by the menu, overview and pages. */
export function QueueProvider({ children }: { children: React.ReactNode }) {
  const withStatus = (name: string, status: string) => () =>
    query(collection(db, name), where("status", "==", status));

  const verifications = useRows("q:ids", withStatus("identityVerifications", "pending"));
  const disputes = useRows("q:disputes", withStatus("disputes", "open"));
  const refunds = useRows("q:refunds", withStatus("transactions", "refund_due"));
  const reviews = useRows("q:reviews", withStatus("transactions", "needs_review"));
  const withdrawals = useRows("q:withdrawals", withStatus("transactions", "processing"));
  const alerts = useRows("q:alerts", withStatus("adminAlerts", "open"));

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  return (
    <QueueContext.Provider
      value={{ verifications, disputes, refunds, reviews, withdrawals, alerts, now }}
    >
      {children}
    </QueueContext.Provider>
  );
}

export function useQueues() {
  const queues = useContext(QueueContext);
  if (!queues) throw new Error("useQueues needs a QueueProvider");
  return queues;
}
