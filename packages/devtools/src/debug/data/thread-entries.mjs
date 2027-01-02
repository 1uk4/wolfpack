// Turns submitted to the wolf, each a user message and a scripted reply of 150 words. The size is turns; the header gets entries.
export const threadEntries = {
  name: "threadEntries",
  sizes: { "1x": 50, "10x": 500 },
  async build({ say }, turns) {
    for (let i = 1; i <= turns; i++) await say(`!say 150 seed${i % 1000}`);
  },
  read: async ({ home }) => (await home()).messages.length,
};
