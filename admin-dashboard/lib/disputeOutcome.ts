export type DisputeOutcome = "release" | "refund";

export function canConfirmResolution(
  summary: string,
  outcome: DisputeOutcome | null | undefined,
): boolean {
  return summary.trim().length > 0 && (outcome === "release" || outcome === "refund");
}

// resolveDispute requires exactly one of releasePayment / refundEmployer.
export function buildResolvePayload(
  disputeId: string,
  summary: string,
  outcome: DisputeOutcome | null | undefined,
) {
  if (!canConfirmResolution(summary, outcome)) {
    throw new Error("A resolution summary and an outcome are required.");
  }
  return {
    disputeId,
    resolution: summary.trim(),
    releasePayment: outcome === "release",
    refundEmployer: outcome === "refund",
  };
}
