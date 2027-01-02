export const graphNodes = {
  name: "graphNodes",
  read: async ({ graph }) => ({ graphNodes: (await graph()).length }),
};
