import { timedFetch } from "./timed.mjs";
import { wholeNumber } from "./value.mjs";

export const slowHub = {
  option: "slow-hub",
  type: "string",
  make(value) {
    const ms = wholeNumber("slow-hub", value, 10, 5000);
    let asked = 0;
    let wires;
    return {
      name: `slow-hub-${ms}ms`,
      hubDelayMs: ms,
      async start({ page, stack }) {
        wires = stack.wires;
        asked = await timedFetch(page, "/healthz");
      },
      applied() {
        if (asked < ms) return `an answer of the hub reached the console after ${Math.round(asked)} ms`;
        if (!wires.wolfHub.held()) return "nothing the hub sent the wolf was held";
      },
    };
  },
};
