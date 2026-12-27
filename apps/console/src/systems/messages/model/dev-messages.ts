import type { WolfMessage } from "@wolfpack/protocol";

/**
 * DEV ONLY (never in a production build): `localStorage["wolfpack.devMessages"]` = `sample` | `empty` | `loading` | `error` makes the
 * Messages view show that state without asking the hub, so each one can be looked at. Undefined: ask the hub.
 */
export function devMessages(): Promise<WolfMessage[]> | undefined {
  if (process.env.NODE_ENV === "production" || typeof localStorage === "undefined") return undefined;
  const kind = localStorage.getItem("wolfpack.devMessages");
  if (kind === "empty") return Promise.resolve([]);
  if (kind === "loading") return new Promise(() => {});
  if (kind === "error") return Promise.reject(new Error("failed to fetch"));
  if (kind !== "sample") return undefined;
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const row = (n: number, min: number, over: Partial<WolfMessage>): WolfMessage => ({
    id: `msg-sample-${n}`,
    from: "alpha",
    to: "beta",
    text: "The build notes are ready.",
    createdAt: ago(min),
    status: "pending",
    ...over,
  });
  return Promise.resolve([
    row(5, 2, { text: "Can you review the release notes?\n\nThey are in the shared folder.\n- section one\n- section two <not html>" }),
    row(4, 40, { from: "beta", to: "alpha", status: "promoted", text: `A long single line: ${"and more words ".repeat(20)}` }),
    row(3, 180, { status: "sent" }),
    row(2, 600, { from: "beta", to: "alpha", status: "sent", deliveredAt: ago(590) }),
    row(1, 3000, { status: "declined", reason: "Not this week." }),
  ]);
}
