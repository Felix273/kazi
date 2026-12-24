"use client";

import { useEffect, useRef, useState } from "react";
import { Query, onSnapshot } from "firebase/firestore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = { id: string; [field: string]: any };

export interface Rows {
  rows: Row[];
  loading: boolean;
  error: string | null;
}

export function describeError(error: { code?: string; message?: string }) {
  if (error.code === "permission-denied") {
    return "You do not have access to this. Sign out and back in, then check that you are on the team.";
  }
  if (error.code === "failed-precondition" && /index/i.test(error.message || "")) {
    return "A database index is missing or still being built. Deploy the Firestore indexes, then try again in a few minutes.";
  }
  if (error.code === "unavailable") return "The database cannot be reached. Check your connection.";
  return error.message || "Something went wrong.";
}

/**
 * Live rows for a query. `key` must change whenever the query does. Pass a
 * function that returns null to wait.
 */
export function useRows(key: string, build: () => Query | null): Rows {
  const [state, setState] = useState<Rows & { key: string }>({
    key,
    rows: [],
    loading: true,
    error: null,
  });
  const latest = useRef(build);
  latest.current = build;

  useEffect(() => {
    const query = latest.current();
    if (!query) {
      setState({ key, rows: [], loading: false, error: null });
      return;
    }
    return onSnapshot(
      query,
      (snapshot) =>
        setState({
          key,
          rows: snapshot.docs.map((item) => ({ ...item.data(), id: item.id })),
          loading: false,
          error: null,
        }),
      (error) => setState({ key, rows: [], loading: false, error: describeError(error) })
    );
  }, [key]);

  // Never show the previous query's rows under the new one's heading.
  return state.key === key ? state : { rows: [], loading: true, error: null };
}
