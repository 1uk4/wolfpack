import type { CutoverStep } from "../types.js";

/** A placeholder for a step that is not built yet: plan says so, apply refuses. */
export function stubStep(name: string, owner: string): CutoverStep {
  return {
    name,
    check: () => ({ state: "pending", detail: "not implemented" }),
    plan: () => [`not implemented (${owner})`],
    run: () => {
      throw new Error(`step ${name} is not implemented yet (${owner})`);
    },
  };
}
