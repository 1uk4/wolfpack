import type { ModelRow } from "@wolfpack/protocol";

/** DEV ONLY (never in a production build): `localStorage["wolfpack.devPluginProvider"]="1"` adds a fake plug-in provider to a wolf's catalog so the picker's plug-in group can be checked without a real plug-in. */
export const withDevFixture = (rows: ModelRow[]): ModelRow[] => {
  if (process.env.NODE_ENV === "production" || typeof localStorage === "undefined" || localStorage.getItem("wolfpack.devPluginProvider") !== "1") return rows;
  const base = {
    provider: "fixture-plugin",
    providerLabel: "Fixture Cloud",
    source: "plugin" as const,
    kind: "chat" as const,
    codingChat: true,
    reachable: true,
  };
  return [
    ...rows,
    { ...base, id: "fx-large", label: "Fixture Large", hint: "Deep thinking", price: { input: 4, output: 12 }, contextWindow: 200_000 },
    { ...base, id: "fx-small", label: "Fixture Small", hint: "Fast", price: { input: 0.5, output: 1.5 } },
  ];
};
