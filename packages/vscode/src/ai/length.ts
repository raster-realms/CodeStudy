/** How long AI answers are (codestudy.ai.responseLength), shortest first. */
export const RESPONSE_LENGTHS = ["brief", "short", "normal", "detailed"] as const;
export type ResponseLength = (typeof RESPONSE_LENGTHS)[number];

const LENGTH: Record<ResponseLength, { label: string; paragraph: string; rule: string }> = {
  brief: {
    label: "Brief",
    paragraph: "2 to 3 sentences",
    rule: "Length: brief. The whole answer is a few sentences (or a few short bullets per required section). Keep only what's essential.",
  },
  short: {
    label: "Short",
    paragraph: "3 to 4 sentences",
    rule: "Length: short. Keep the whole answer to about half a screen; prefer short bullets.",
  },
  normal: { label: "Normal", paragraph: "3 to 5 sentences", rule: "" },
  detailed: {
    label: "Detailed",
    paragraph: "6 to 8 sentences",
    rule: "Length: detailed. Be thorough: cover edge cases, assumptions and the reasoning behind the code.",
  },
};

export const lengthLabel = (l: ResponseLength) => LENGTH[l].label;

/** How long a one-paragraph answer is, e.g. "3 to 5 sentences". */
export const paragraphLength = (l: ResponseLength) => LENGTH[l].paragraph;

/** Appended to every task prompt; empty for "normal". */
export const lengthRule = (l: ResponseLength) => LENGTH[l].rule;
