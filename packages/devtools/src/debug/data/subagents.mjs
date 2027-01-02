import { words } from "./words.mjs";

const AT_ONCE = 5;

export const subagents = {
  name: "subagents",
  sizes: { "1x": 10, "10x": 100 },
  async build({ say, children, until }, count) {
    for (let from = 0; from < count; from += AT_ONCE) {
      const calls = Array.from({ length: Math.min(AT_ONCE, count - from) }, (_, n) => [
        "subagent",
        { agent: "scout", name: `made${from + n + 1}`, task: `!say 150 child${(from + n + 1) % 1000}\n${words(from + n, 30)}`, cwd: "." },
      ]);
      await say(`!calls ${JSON.stringify(calls)}`);
      await until(async () => (await children()).filter((c) => c.state === "done").length === from + calls.length, `sub-agents ${from + 1} onwards finish`);
    }
  },
  read: async ({ children }) => (await children()).filter((c) => c.state === "done").length,
};
