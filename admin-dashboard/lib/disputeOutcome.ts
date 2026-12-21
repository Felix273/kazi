export type DisputeOutcome = "release" | "refund" | "dismiss";

export function canConfirmResolution(
  summary: string,
  outcome: DisputeOutcome | null | undefined,
): boolean {
  return (
    summary.trim().length > 0 &&
    (outcome === "release" || outcome === "refund" || outcome === "dismiss")
  );
}

// resolveDispute requires exactly one of releasePayment / refundEmployer / dismiss.
export function buildResolvePayload(
  disputeId: string,
  summary: string,
  outcome: DisputeOutcome | null | undefined,
) {
  if (!canConfirmResolution(summary, outcome)) {
    throw new Error("A resolution summary and an outcome are required.");
  }
  const base = {
    disputeId,
    resolution: summary.trim(),
    releasePayment: outcome === "release",
    refundEmployer: outcome === "refund",
  };
  return outcome === "dismiss" ? { ...base, dismiss: true } : base;
}
