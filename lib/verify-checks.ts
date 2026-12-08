/**
 * The 5 verification checks, as data. Pure module (no "use client", no
 * imports) because both sides use it: the server agent validates the
 * model's verdict against these ids, and the client renders them.
 *
 * Kept to five on purpose. The old ten-check list buried the signal:
 * safety, bundling and "no war" are handled by the clarity and
 * objectivity gates below, and every extra check was another way for
 * a fine market to be rejected.
 *
 * None of these depend on a resolution-source or criteria field. The
 * agent judges the market's own question and the public reporting it
 * finds.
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
    id: "objective",
    name: "Outcome is objective and measurable",
    meaning:
      "The result is public and factual — a score, a price, an official announcement, a dated event — not an opinion, a matter of taste, or something only the creator can decide.",
  },
];
