"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

const names: Record<string, Promise<string>> = {};

function nameOf(id: string) {
  if (!names[id]) {
    names[id] = getDoc(doc(db, "users", id))
      .then((user) => (user.exists() ? user.data().name || "No name" : "Deleted account"))
      .catch(() => {
        delete names[id];
        return id;
      });
  }
  return names[id];
}

const link = "text-emerald-800 font-medium hover:underline";

export function Person({ id }: { id?: string | null }) {
  const [name, setName] = useState("");
  useEffect(() => {
    let current = true;
    setName("");
    if (id) nameOf(id).then((value) => current && setName(value));
    return () => {
      current = false;
    };
  }, [id]);
  if (!id) return <span className="text-slate-500">—</span>;
  return (
    <Link href={`/users/detail?id=${encodeURIComponent(id)}`} className={link}>
      {name || "…"}
    </Link>
  );
}

export function JobLink({ id, children }: { id?: string | null; children?: React.ReactNode }) {
  if (!id) return <span className="text-slate-500">—</span>;
  return (
    <Link href={`/jobs/detail?id=${encodeURIComponent(id)}`} className={link}>
      {children || "View job"}
    </Link>
  );
}
