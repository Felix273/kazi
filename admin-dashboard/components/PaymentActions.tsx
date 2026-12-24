"use client";

import React from "react";
import { kes } from "@/lib/format";
import type { Row } from "@/lib/useRows";
import { ActionButton, reasonField } from "@/components/ActionButton";
import { isStuck, useQueues } from "@/context/QueueContext";

const receiptField = {
  name: "receipt",
  label: "M-Pesa receipt number",
  hint: "From the M-Pesa portal, such as SGH7X2K9QP. Each receipt can be used once.",
};

/** What staff can do about one payment, or nothing when it needs no one. */
export function PaymentActions({ payment }: { payment: Row }) {
  const { now } = useQueues();
  const data = { transactionId: payment.id };

  if (payment.status === "needs_review") {
    return (
      <ActionButton
        kind="primary"
        label="Settle"
        title="Settle this payment"
        description={payment.reviewReason || "Check this payment in the M-Pesa portal."}
        confirm="Settle payment"
        action="adminSettleRefund"
        data={data}
        fields={[
          {
            name: "outcome",
            label: "What did you find?",
            type: "select",
            options: [
              ...(payment.receivedAmount > 0
                ? [{ value: "refunded", label: `${kes(payment.receivedAmount)} arrived: add it to their Kazi wallet` }]
                : []),
              { value: "no_refund", label: "Nothing to refund" },
            ],
          },
          { ...reasonField("What you checked."), label: "Note" },
        ]}
      />
    );
  }
  if (payment.type === "withdrawal" && payment.status === "processing") {
    if (!isStuck(payment, now)) return <span className="text-slate-600">Waiting for Safaricom</span>;
    return (
      <ActionButton
        kind="primary"
        label="Settle"
        title={`Settle a withdrawal of ${kes(payment.amount)}`}
        description={
          <>
            Safaricom never confirmed this. Look for a payment to <strong>{payment.phone}</strong> in the M-Pesa
            portal before you choose. Returning money that was already sent pays them twice.
          </>
        }
        confirm="Settle withdrawal"
        action="adminSettleWithdrawal"
        data={data}
        fields={[
          {
            name: "outcome",
            label: "What does the portal show?",
            type: "select",
            options: [
              { value: "paid", label: "They were paid" },
              { value: "not_paid", label: "Not paid: return it to their wallet" },
            ],
          },
          { ...receiptField, when: (values) => values.outcome === "paid" },
          { ...reasonField("What you checked."), label: "Note" },
        ]}
      />
    );
  }
  return null;
}
