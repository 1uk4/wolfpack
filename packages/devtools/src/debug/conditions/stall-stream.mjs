import { wholeNumber } from "./value.mjs";

export const stallStream = {
  option: "stall-stream",
  type: "string",
  make(value) {
    const after = wholeNumber("stall-stream", value, 1, 100_000);
    let seen = 0;
    let stalled;
    let withheld = 0;
    return {
      name: `fault-stream-stall-after-${after}-events`,
      mayHideText: true,
      event(block, send) {
        if (stalled) return void withheld++;
        send(block);
        if (++seen < after) return;
        stalled = send.to;
        stalled.muted = true;
      },
      applied: () => (withheld ? undefined : `nothing was held back: the console was sent ${seen} events`),
    };
  },
};
