"use client";

import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Row, describeError } from "@/lib/useRows";

/** One live document. `row` is null when it does not exist. */
export function useRow(path: string | null) {
  const [state, setState] = useState<{
    path: string | null;
    row: Row | null;
    loading: boolean;
    error: string | null;
  }>({ path, row: null, loading: true, error: null });

  useEffect(() => {
    if (!path) return;
    return onSnapshot(
      doc(db, path),
      (item) =>
        setState({
          path,
          row: item.exists() ? { ...item.data(), id: item.id } : null,
          loading: false,
          error: null,
        }),
      (error) => setState({ path, row: null, loading: false, error: describeError(error) })
    );
  }, [path]);

  if (!path) return { row: null, loading: false, error: null };
  return state.path === path ? state : { row: null, loading: true, error: null };
}
