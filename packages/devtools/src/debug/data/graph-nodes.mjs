// Not built on its own: the KB entries and work items make the nodes.
export const graphNodes = {
  name: "graphNodes",
  read: async ({ graph }) => (await graph()).length,
};
