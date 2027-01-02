import { wholeNumber } from "./value.mjs";

export const cutStream = {
  option: "cut-stream",
  type: "string",
  make(value) {
    const after = wholeNumber("cut-stream", value, 1, 100_000);
    let seen = 0;
    let cut = false;
    let reopened = false;
    return {
      name: `fault-stream-cut-after-${after}-events`,
      mayHideText: true,
      opened() {
        if (cut) reopened = true;
      },
      event(block, send, end) {
        send(block);
        if (cut || ++seen < after) return;
        cut = true;
        end();
      },
      applied() {
        if (!cut) return `the stream was not cut: the console was sent ${seen} events`;
        if (!reopened) return "the stream was cut and the console did not open it again";
      },
    };
  },
};
