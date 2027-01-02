import { wholeNumber } from "./value.mjs";

export const repeatEvents = {
  option: "repeat-events",
  type: "string",
  make(value) {
    const every = wholeNumber("repeat-events", value, 2, 100_000);
    let seen = 0;
    let repeated = 0;
    return {
      name: `fault-events-repeat-every-${every}`,
      mayHideText: true,
      event(block, send) {
        send(block);
        if (++seen % every === 0 && send(block)) repeated++;
      },
      applied: () => (repeated ? undefined : `no event was repeated: the console was sent ${seen}`),
    };
  },
};
