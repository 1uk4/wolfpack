import { timedFetch } from "./timed.mjs";
import { wholeNumber } from "./value.mjs";

export const slowNetwork = {
  option: "slow-network",
  type: "string",
  make(value) {
    const [delay, kbps = "2000"] = value.split(":");
    const ms = wholeNumber("slow-network", delay, 10, 2000);
    const rate = wholeNumber("slow-network", kbps, 50, 100_000);
    let took = 0;
    return {
      name: `slow-network-${ms}ms-${rate}kbps`,
      link: { delayMs: ms, bytesPerSecond: (rate * 1000) / 8 },
      async start({ page }) {
        took = await timedFetch(page, "/");
      },
      applied: () => (took < 2 * ms ? `a file reached the console after ${Math.round(took)} ms, less than the two delays` : undefined),
    };
  },
};
