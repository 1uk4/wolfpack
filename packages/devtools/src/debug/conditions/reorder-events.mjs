import { wholeNumber } from "./value.mjs";

const ALONE_MS = 1000;

export const reorderEvents = {
  option: "reorder-events",
  type: "string",
  make(value) {
    const every = wholeNumber("reorder-events", value, 2, 100_000);
    let seen = 0;
    let swapped = 0;
    let held;
    const release = () => {
      clearTimeout(held?.timer);
      held?.send(held.block);
      held = undefined;
    };
    return {
      name: `fault-events-reorder-every-${every}`,
      mayHideText: true,
      flush: release,
      event(block, send) {
        const late = held?.send === send;
        if (++seen % every === 0 && !late) {
          release();
          held = { block, send, timer: setTimeout(release, ALONE_MS) };
          return;
        }
        send(block);
        if (late) {
          swapped++;
          release();
        }
      },
      applied: () => (swapped ? undefined : `no two events changed places: the console was sent ${seen}`),
    };
  },
};
