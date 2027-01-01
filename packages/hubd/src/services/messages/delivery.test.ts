import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CommandArgsSchemas } from "@wolfpack/protocol";
import { hubRoots } from "../../ports/layout.js";
import { createApprovalStore } from "../work/work-approvals.js";
import { createMessageDelivery, type MessageCommand } from "./delivery.js";
import { createWolfMessageStore } from "./wolf-messages.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const BY = { actor: "owner", device: "tok-1" };
const DAY = 86_400_000;

/** Every wolf lives on the one host "h". `refuse` names the wolves whose wolfd fails. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-deliver-"));
  tmp.push(dir);
  const clock = { at: Date.parse("2026-01-01T00:00:00Z") };
  const now = () => new Date(clock.at);
  const approvals = createApprovalStore({ roots: hubRoots(dir), dataDir: dir, knownWolf: () => true });
  const store = createWolfMessageStore({ dataDir: dir, approvals, now });
  const sent: string[] = [];
  const refuse = new Set<string>();
  const onRun: { fn?: (c: MessageCommand) => void } = {};
  const delivery = createMessageDelivery({
    store,
    write: async (fn) => fn(),
    hostOf: () => "h",
    now,
    run: async (_h, c) => {
      onRun.fn?.(c);
      const wolf = c.kind === "message.deliver" ? c.args.to : c.args.from;
      // Like a machine: a command it cannot parse is not answered ok.
      const ok = !refuse.has(wolf) && CommandArgsSchemas[c.kind].safeParse(c.args).success;
      if (ok) sent.push(`${c.kind} ${wolf} ${c.args.id}`);
      return { status: 200, body: { id: "c", ok, ...(ok ? {} : { code: "internal" as const }) } };
    },
  });
  const approved = (from: string, to: string) => {
    const { id } = store.create({ from, to, text: "t" });
    store.decideMessage(id, "sent", BY);
    return id;
  };
  return { store, delivery, sent, refuse, onRun, clock, approved };
}

describe("wolf message delivery", () => {
  it("goes on to other wolves of the host when one wolf fails", async () => {
    const s = setup();
    s.refuse.add("beta");
    s.approved("alpha", "beta");
    const id = s.approved("alpha", "gamma");
    await s.delivery.deliver("h", { force: true });
    expect(s.sent).toContain(`message.deliver gamma ${id}`);
    expect(s.store.get(id).deliveredAt).toBeDefined();
  });

  it("goes on past a command no machine could parse", async () => {
    const s = setup();
    s.approved("alpha", "b".repeat(70));
    const id = s.approved("alpha", "gamma");
    await s.delivery.deliver("h", { force: true });
    expect(s.sent).toContain(`message.deliver gamma ${id}`);
  });

  it("sends what is decided while an attempt is running", async () => {
    const s = setup();
    s.approved("alpha", "beta");
    let late: string | undefined;
    s.onRun.fn = () => {
      if (late) return;
      late = s.approved("alpha", "gamma");
      void s.delivery.deliver("h", { force: true });
    };
    await s.delivery.deliver("h", { force: true });
    expect(s.sent).toContain(`message.deliver gamma ${late}`);
  });

  it("sends nothing 30 days after the decision and keeps the message", async () => {
    const s = setup();
    const id = s.approved("alpha", "beta");
    s.clock.at += 30 * DAY + 1;
    await s.delivery.deliver("h", { force: true });
    expect(s.sent).toEqual([]);
    expect(s.store.get(id)).toMatchObject({ status: "sent", text: "t" });
  });
});
