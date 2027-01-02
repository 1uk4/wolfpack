import { wholeNumber } from "./value.mjs";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const answers = (url) =>
  fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) }).then(
    () => true,
    () => false,
  );

export const lostHub = {
  option: "lost-hub",
  type: "string",
  make(value) {
    const ms = wholeNumber("lost-hub", value, 500, 60_000);
    let why = "no reply streamed, so the hub was never stopped";
    return {
      name: `fault-hub-lost-${ms}ms`,
      mayHideText: true,
      async streaming({ stack }) {
        const { busy } = await stack.wolfd("GET", `/v1/threads/${encodeURIComponent("w1/home")}?limit=1`);
        await stack.stopHub();
        const gone = !(await answers(stack.hubUrl));
        await pause(ms);
        await stack.startHub();
        const back = await answers(stack.hubUrl);
        if (!busy) why = "the reply had ended before the hub stopped";
        else if (!gone) why = "the hub still answered after it was stopped";
        else why = back ? undefined : "the hub did not answer again";
      },
      applied: () => why,
    };
  },
};
