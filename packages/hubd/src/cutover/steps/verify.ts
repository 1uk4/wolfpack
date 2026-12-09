import type { CutoverStep } from "../types.js";
import { verifyCutover } from "../verify.js";

/** Post-apply checks. Pending until they pass, so a failing verify stops apply with the problems listed. */
export const verifyStep: CutoverStep = {
  name: "verify",
  check: async (c) => ((await verifyCutover(c)).length ? { state: "pending" } : { state: "done" }),
  plan: () => ["verify the snapshot, pack.yaml, work and KB counts and the ETag epoch"],
  run: async (c) => {
    const p = await verifyCutover(c);
    if (p.length) throw new Error(`verify failed: ${p.join("; ")}`);
  },
};
