/**
 * The 5 resolution checks, as data. Pure module (no "use client", no
 * imports) because both sides use it: the server agent validates the
 * model's verdict against these ids, and the client renders them.
 *
 * Kept to five on purpose, mirroring the Verify agent. The old
 * ten-check list buried the signal: criteria/source clarity, "no
 * conflict" and "no rigging" are all decided by the evidence and
 * as-of-end gates below, and every extra check was another way for a
 * market with a clear winner to be cancelled. A price market is
 * decided by the verified end-time price; a news market by the
 * sources. Five checks, one verdict.
 *
 * None of these depend on a resolution-source or criteria field. The
 * agent judges the market's own question and the public reporting it
 * finds, as of the end time.
 */

export interface ResolveCheck {
  id: string;
  name: string;
  passed: boolean;
  reason: string;
  /** True when the check does not apply — rendered neutrally, not as a pass or fail. */
  skipped?: boolean;
}

export const RESOLVE_CHECKS: { id: string; name: string; meaning: string }[] = [
  {
    id: "ended",
    name: "Market has ended",
    meaning:
      "The end time has passed, so the outcome can be decided now. A market that has not ended yet cannot be resolved.",
  },
  {
    id: "evidence",
    name: "Outcome backed by evidence",
    meaning:
      "The outcome is confirmed by real evidence: the verified coin price at the end time (price markets), or multiple independent sources reporting the same result (news markets). One lone snippet is not enough.",
  },
  {
    id: "clear",
    name: "Clearly YES or NO",
    meaning:
      "The evidence points to one side, not both. For a price market, the verified end-time price is compared with the threshold in the question.",
  },
  {
    id: "as-of-end",
    name: "Decided by the end time",
    meaning:
      "What happened before the end time decides it. Anything that happened after the end time is ignored.",
  },
  {
    id: "justified",
    name: "Verdict is justified",
    meaning:
      "Every claim behind the verdict is backed by a cited source or the verified price. No winner is declared on a claim with no source behind it.",
  },
];
