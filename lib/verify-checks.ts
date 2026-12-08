/**
 * The 5 verification checks, as data. Pure module (no "use client", no
 * imports) because both sides use it: the server agent validates the
 * model's verdict against these ids, and the client renders them.
 *
 * Kept to five on purpose. The old ten-check list buried the signal:
 * safety, bundling, subjectivity and "no war" are handled by the
 * clarity and criteria gates below, and every extra check was another
 * way for a fine market to be rejected.
 *
 * None of these depend on a resolution-source field — the create form
 * no longer asks for one. The agent judges the market's own text and
 * the public reporting it finds.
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
    id: "criteria",
    name: "Resolution criteria are precise",
    meaning:
      "Two strangers reading the criteria would agree on the outcome: the threshold, the deadline and what counts are all written down. No vague 'as reported' wording, no two reasonable readings.",
  },
];
