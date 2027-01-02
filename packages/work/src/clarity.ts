const HEADER = "WRITING CLEARLY (never overrides the output format, limits or leave-out rules):";
const ACTOR = "- Name who or what acts. If the input does not say, do not guess.";
export const CLARITY_CERTAINTY = "- Keep the certainty (likely, not tested, reported by). Never turn a guess into a fact.";

export const CLARITY_BLOCK = [
  HEADER,
  ACTOR,
  "- Use one name per thing.",
  '- Make "it" and "this" point to one clear thing.',
  "- Explain a label the first time, using only what the input says.",
  "- Put one fact in each sentence, condition first.",
  CLARITY_CERTAINTY,
  '- No filler. No empty "-ing" ending.',
  "- Stay as short as you would without these rules. Add no sentence, line or heading for them.",
].join("\n");

export const CLARITY_SHORT = [HEADER, ACTOR, CLARITY_CERTAINTY].join("\n");
