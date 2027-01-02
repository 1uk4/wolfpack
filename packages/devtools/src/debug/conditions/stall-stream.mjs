import { wholeNumber } from "./value.mjs";

const PING_WAIT = 40_000;

export const stallStream = {
  option: "stall-stream",
  type: "string",
  make(value) {
    const [count, mode] = value.split(":");
    const after = wholeNumber("stall-stream", count, 1, 100_000);
    if (mode !== undefined && mode !== "pings") throw new Error(`--stall-stream takes <events> or <events>:pings, not "${value}"`);
    let seen = 0;
    let stalled;
    let withheld = 0;
    let pings = 0;
    let since;
    const after_s = () => ((Date.now() - since) / 1000).toFixed(1);
    return {
      name: `fault-stream-stall-after-${after}-events${mode ? "-pings-pass" : ""}`,
      mayHideText: true,
      event(block, send) {
        if (send.to === stalled) return void withheld++;
        send(block);
        if (stalled || ++seen < after) return;
        since = Date.now();
        stalled = send.to;
        stalled.muted = true;
        if (mode) stalled.onPing = () => pings++;
      },
      opened() {
        if (stalled) console.error(`stall: the stream was opened again ${after_s()} s after the stall`);
      },
      replied({ full }) {
        if (!stalled) return;
        const s = full && ((full - since) / 1000).toFixed(1);
        console.error(
          full ? `stall: the full reply was shown ${s} s after the stall` : `stall: the full reply had not returned ${after_s()} s after the stall`,
        );
      },
      async end() {
        const until = Date.now() + PING_WAIT;
        while (mode && stalled && !pings && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
      },
      applied() {
        if (!withheld) return `nothing was held back: the console was sent ${seen} events`;
        if (mode && !pings) return "no ping reached the console after the stall began";
      },
    };
  },
};
