"use client";

import React, { useCallback, useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { dateTime } from "@/lib/format";
import { Badge, Card, DataTable, PageHeader } from "@/components/ui";
import { ActionButton, reasonField } from "@/components/ActionButton";

interface Member {
  id: string;
  uid: string;
  email: string | null;
  name: string | null;
  lastSignInAt: string | null;
  hasTwoStep: boolean;
}

export default function TeamPage() {
  const { user } = useAuth();
  const [state, setState] = useState<{ rows: Member[]; loading: boolean; error: string | null }>({
    rows: [],
    loading: true,
    error: null,
  });
  const load = useCallback(async () => {
    try {
      const result = await httpsCallable(functions, "adminListTeam")({});
      const { team } = result.data as { team: Omit<Member, "id">[] };
      setState({ rows: team.map((member) => ({ ...member, id: member.uid })), loading: false, error: null });
    } catch (failure) {
      setState({ rows: [], loading: false, error: (failure as Error).message });
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <PageHeader
        title="Team"
        description="Everyone here can do everything in the back office, including payments and adding more people. Nobody gets in without two-step sign-in."
      >
        <ActionButton
          kind="primary"
          label="Add someone"
          title="Give someone back office access"
          description="They need a Kazi account with an email and password first. Check with them that the account is theirs, and have them sign in and set up their phone straight away."
          confirm="Give access"
          action="adminSetTeamMember"
          data={{ isMember: true }}
          fields={[{ name: "email", label: "Their email" }, reasonField("Such as their job on the team.")]}
          onDone={load}
        />
      </PageHeader>
      <Card flush>
        <DataTable<Member>
          data={state}
          empty="Nobody has access."
          columns={[
            {
              label: "Person",
              cell: (row) => (
                <>
                  <p className="font-medium">
                    {row.name || row.email || row.uid}
                    {row.uid === user?.uid && " (you)"}
                  </p>
                  {row.name && <p className="text-slate-600">{row.email}</p>}
                </>
              ),
            },
            {
              label: "Two-step sign-in",
              cell: (row) => <Badge status={row.hasTwoStep ? "two_step_on" : "two_step_missing"} />,
            },
            { label: "Last sign-in", cell: (row) => dateTime(row.lastSignInAt) },
            {
              label: "",
              cell: (row) =>
                row.uid !== user?.uid && (
                  <div className="flex flex-wrap justify-end gap-2">
                    {row.hasTwoStep && (
                      <ActionButton
                        label="Reset two-step"
                        title={`Reset two-step sign-in for ${row.email || row.uid}?`}
                        description="For a lost or new phone. Call them first to make sure they asked for it: until they set up a new phone, their password is enough to do it."
                        confirm="Reset"
                        action="adminResetTwoStep"
                        data={{ uid: row.uid }}
                        fields={[reasonField("How you checked that it was them.")]}
                        onDone={load}
                      />
                    )}
                    {row.email && (
                      <ActionButton
                        kind="danger"
                        label="Remove access"
                        title={`Remove ${row.email}?`}
                        description="A browser they are signed in to can keep working for up to an hour."
                        confirm="Remove access"
                        action="adminSetTeamMember"
                        data={{ email: row.email, isMember: false }}
                        fields={[reasonField("Only the team sees this.")]}
                        onDone={load}
                      />
                    )}
                  </div>
                ),
            },
          ]}
        />
      </Card>
    </>
  );
}
