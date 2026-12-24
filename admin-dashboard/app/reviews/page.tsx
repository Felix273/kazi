"use client";

import React, { useState } from "react";
import { collection, limit, orderBy, query } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useRows } from "@/lib/useRows";
import { Card, LoadMore, PageHeader } from "@/components/ui";
import { ReviewTable } from "@/components/ReviewTable";

const PAGE = 50;

export default function ReviewsPage() {
  const [shown, setShown] = useState(PAGE);
  const data = useRows(`reviews:${shown}`, () =>
    query(collection(db, "ratings"), orderBy("createdAt", "desc"), limit(shown))
  );
  return (
    <>
      <PageHeader title="Reviews" description="What employers and workers said about each other, newest first." />
      <Card flush>
        <ReviewTable data={data} empty="No reviews yet." />
        <LoadMore shown={data.rows.length} limit={shown} onMore={() => setShown(shown + PAGE)} />
      </Card>
    </>
  );
}
