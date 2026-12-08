/**
 * The 5 verification checks, as data. Pure module (no "use client", no
 * imports) because both sides use it: the server agent validates the
 * model's verdict against these ids, and the client renders them.
 *
 * Kept to five on purpose. The old ten-check list buried the signal:
 * safety, bundling, subjectivity and "no war" are all handled by the
 * question/clarity/source gates below, and every extra check was
 * another way for a fine market to be rejected.
 */

export interface VerifyCheck {
  id: string;
  name: string;
  passed: boolean;
  reason: string;
}

export const VERIFY_CHECKS: { id: string; name: string; meaning: string }[] = [
  {
    id: "timing",
    name: "Timing is right",
    meaning:
      "The start is in the near future, the end is after the start, the market runs at least 1 hour, and the result can realistically be known by the end.",
  },
  {
    id: "yes-no",
    name: "Clear YES/NO outcome",
    meaning:
      "The market asks one question with one clean YES or NO result — not several questions bundled together, not a matter of opinion or taste.",
  },
  {
    id: "real",
    name: "Event is real and well-defined",
    meaning:
      "The event exists and is clearly defined. Future events count: the thing it is about must exist and be defined, not have already happened.",
  },
  {
    id: "timeframe",
    name: "Has a clear timeframe",
    meaning:
      "A clear end date and time exists, and the question's own timeframe matches that end time.",
  },
  {
    id: "resolvable",
    name: "Resolvable by a credible source",
    meaning:
      "The criteria say exactly what makes it YES — the threshold, the deadline and what counts — and a real public source will publish that outcome, so two strangers reading it would agree on the result.",
  },
];
