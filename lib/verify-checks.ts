/**
 * The 10 verification checks, as data. Pure module (no "use client", no
 * imports) because both sides use it: the server agent validates the
 * model's verdict against these ids, and the client renders them.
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
    id: "safe",
    name: "Not violent, sexual, or harmful",
    meaning:
      "Not about violence, terrorism, sexual content, or anything that encourages harm.",
  },
  {
    id: "yes-no",
    name: "Clear YES/NO outcome",
    meaning: "The result can be judged as one clean YES or NO.",
  },
  {
    id: "single",
    name: "Single question, one outcome",
    meaning: "One outcome only, not several questions bundled together.",
  },
  {
    id: "criteria",
    name: "Resolution criteria are precise",
    meaning:
      "Two strangers reading the criteria would agree on the outcome: the threshold, the deadline and what counts are all written down.",
  },
  {
    id: "source",
    name: "Resolution source is credible and will report it",
    meaning:
      "The named source is a real public source that covers this event, and the page or section that will report the outcome actually exists.",
  },
  {
    id: "real",
    name: "Event is real and well-defined",
    meaning:
      "The event exists and is clearly defined. Future events count: the thing it is about must exist and be defined, not have already happened.",
  },
  {
    id: "objective",
    name: "Not subjective",
    meaning:
      "The outcome is factual and measurable, not an opinion, taste, or popularity contest.",
  },
  {
    id: "no-war",
    name: "Not an open-ended war or conflict",
    meaning: "No war or conflict market with no defined end or winner.",
  },
  {
    id: "timeframe",
    name: "Has a clear timeframe",
    meaning:
      "A clear end date and time exists, and the question's own timeframe matches that end time.",
  },
];
