import { wholeNumber } from "./value.mjs";

export const longReply = {
  option: "long-reply",
  type: "string",
  make(value) {
    const words = wholeNumber("long-reply", value, 500, 100_000);
    let recorded = 0;
    return {
      name: `long-reply-${words}-words`,
      words,
      async replied({ stack, tag }) {
        const { messages } = await stack.thread("w1/home");
        const text = messages.filter((m) => m.role === "assistant").map((m) => m.text);
        recorded = Math.max(recorded, ...[...text.join(" ").matchAll(new RegExp(`${tag}-(\\d+)`, "g"))].map((m) => Number(m[1])));
      },
      applied: () => (recorded < words ? `the longest reply the wolf recorded had ${recorded} words` : undefined),
    };
  },
};
