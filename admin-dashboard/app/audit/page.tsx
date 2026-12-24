"use client";

import React, { useState } from "react";
import { collection, limit, orderBy, query } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { dateTime, downloadCsv } from "@/lib/format";
import { useRows } from "@/lib/useRows";
import { Card, ExportButton, LoadMore, PageHeader } from "@/components/ui";
import { HistoryList } from "@/components/History";

const PAGE = 50;

export default function AuditPage() {
  const [shown, setShown] = useState(PAGE);
  const data = useRows(`audit:${shown}`, () =>
    query(collection(db, "adminAudit"), orderBy("createdAt", "desc"), limit(shown))
  );
  return (
    <>
      <PageHeader
        title="Staff history"
        description="Every back office action, who took it and why. Nobody can edit or delete it here."
      >
        <ExportButton
          disabled={data.rows.length === 0}
          onClick={() =>
            downloadCsv(
              "staff-history",
              ["Date", "Action", "By", "Reason", "About", "ID", "Details"],
              data.rows.map((row) => [
                dateTime(row.createdAt),
                row.action,
                row.actorEmail || row.actorId,
                row.reason,
                row.targetType,
                row.targetId,
                row.details ? JSON.stringify(row.details) : "",
              ])
            )
          }
        />
      </PageHeader>
      <Card>
        <HistoryList data={data} />
      </Card>
      <LoadMore shown={data.rows.length} limit={shown} onMore={() => setShown(shown + PAGE)} />
    </>
  );
}
