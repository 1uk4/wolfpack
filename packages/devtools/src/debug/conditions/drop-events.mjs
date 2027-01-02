import { wholeNumber } from "./value.mjs";

const typeOf = (block) => JSON.parse(/^data: ?(.*)$/m.exec(block)[1]).type;

export const dropEvents = {
  option: "drop-events",
  type: "string",
  make(value) {
    const types = /^[a-z]+([-,][a-z]+)*$/.test(value) ? value.split(",") : undefined;
    const every = types ? undefined : wholeNumber("drop-events", value, 2, 100_000);
    let seen = 0;
    let dropped = 0;
    return {
      name: types ? `fault-events-drop-${types.join("-and-")}` : `fault-events-drop-every-${every}`,
      mayHideText: true,
      event(block, send) {
        seen++;
        if (types ? types.includes(typeOf(block)) : seen % every === 0) dropped++;
        else send(block);
      },
      applied: () => (dropped ? undefined : `no event was dropped: the console was sent ${seen}`),
    };
  },
};
