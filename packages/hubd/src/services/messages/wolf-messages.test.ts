import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hubRoots } from "../../ports/layout.js";
import { createApprovalStore } from "../work/work-approvals.js";
import { createSyncFilePort } from "../../ports/sync-files.js";
import { createWolfMessageStore } from "./wolf-messages.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const BY = { actor: "owner", device: "tok-1" };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-msg-"));
  tmp.push(dir);
  const crash = { next: false };
  const real = createSyncFilePort();
  const files = {
    ...real,
    rename: (from: string, to: string) => {
      if (crash.next) throw new Error("crashed");
      real.rename(from, to);
    },
  };
  const open = () => {
    const approvals = createApprovalStore({ roots: hubRoots(dir), dataDir: dir, knownWolf: () => true });
    return { approvals, messages: createWolfMessageStore({ dataDir: dir, approvals, files }) };
  };
  return { ...open(), dir, reopen: open, crash };
}

describe("wolf message store", () => {
  it("keeps a posted message as pending across a restart", () => {
    const s = setup();
    const m = s.messages.create({ from: "alpha", to: "beta", text: "hello", fromThread: "alpha/home" });
    expect(m.id).toMatch(/^msg-/);
    expect(s.reopen().messages.list({ wolf: "beta" })).toMatchObject([{ id: m.id, from: "alpha", to: "beta", text: "hello", status: "pending" }]);
  });

  it("refuses a 21st open message from one sender until one is decided", () => {
    const s = setup();
    const first = s.messages.create({ from: "alpha", to: "beta", text: "0" });
    for (let i = 1; i < 20; i++) s.messages.create({ from: "alpha", to: "beta", text: String(i) });
    expect(() => s.messages.create({ from: "alpha", to: "beta", text: "more" })).toThrow(/20 messages waiting/);
    s.messages.decideMessage(first.id, "declined", BY);
    expect(s.messages.create({ from: "alpha", to: "beta", text: "more" }).status).toBe("pending");
  });

  it("returns the undecided message for the same sender, recipient and text, even at the cap", () => {
    const s = setup();
    const first = s.messages.create({ from: "alpha", to: "beta", text: "0" });
    for (let i = 1; i < 20; i++) s.messages.create({ from: "alpha", to: "beta", text: String(i) });
    expect(s.messages.create({ from: "alpha", to: "beta", text: "0" }).id).toBe(first.id);
    s.messages.promote(first.id);
    expect(s.messages.create({ from: "alpha", to: "beta", text: "0" })).toMatchObject({ id: first.id, status: "promoted" });
    expect(s.messages.list({ wolf: "alpha" })).toHaveLength(20);
    s.messages.decideMessage(first.id, "sent", BY);
    expect(s.messages.create({ from: "alpha", to: "beta", text: "0" }).id).not.toBe(first.id);
  });

  it("lets the first decision win", () => {
    const s = setup();
    const { id } = s.messages.create({ from: "alpha", to: "beta", text: "hello" });
    expect(s.messages.decideMessage(id, "sent", BY).message).toMatchObject({ status: "sent", decidedBy: BY });
    expect(s.messages.decideMessage(id, "declined", BY).message.status).toBe("sent");
    expect(s.messages.get(id).status).toBe("sent");
  });

  it("files one approval request per promoted message, and a decision on the message closes it", () => {
    const s = setup();
    const { id } = s.messages.create({ from: "alpha", to: "beta", text: "hello" });
    const a = s.messages.promote(id);
    const b = s.messages.promote(id);
    expect(b.request.id).toBe(a.request.id);
    expect(a.message).toMatchObject({ status: "promoted", requestId: a.request.id });
    expect(s.approvals.list({ status: "pending" })).toMatchObject([{ kind: "message", messageId: id, from: "alpha", to: "beta", text: "hello" }]);
    s.messages.decideMessage(id, "declined", BY, "not now");
    expect(s.approvals.get(a.request.id)).toMatchObject({ status: "rejected", reason: "not now", decidedBy: BY });
  });

  it("adopts the request filed before a crash instead of filing a second one", () => {
    const s = setup();
    const { id } = s.messages.create({ from: "alpha", to: "beta", text: "hello" });
    s.crash.next = true;
    expect(() => s.messages.promote(id)).toThrow("crashed");
    s.crash.next = false;
    const [filed] = s.approvals.list();
    expect(s.reopen().messages.promote(id)).toMatchObject({ filed: false, request: { id: filed!.id }, message: { status: "promoted" } });
    expect(s.approvals.list()).toHaveLength(1);
  });

  it("applies the first decision to a message a crash left open behind its decided request", () => {
    const s = setup();
    const a = s.messages.create({ from: "alpha", to: "beta", text: "a" });
    const b = s.messages.create({ from: "alpha", to: "beta", text: "b" });
    s.messages.promote(a.id);
    s.messages.promote(b.id);
    for (const id of [a.id, b.id]) {
      s.crash.next = true;
      expect(() => s.messages.decideMessage(id, "declined", BY, "no")).toThrow("crashed");
    }
    s.crash.next = false;
    const again = s.reopen().messages;
    expect(again.decideMessage(a.id, "sent", BY).message).toMatchObject({ status: "declined", reason: "no" });
    again.reconcile();
    expect(again.get(b.id)).toMatchObject({ status: "declined", reason: "no", decidedBy: BY });
  });

  it("does not take a request the hub closed itself (a rollback's orphan sweep) as the owner's decline", () => {
    const s = setup();
    const { id } = s.messages.create({ from: "alpha", to: "beta", text: "hello" });
    const { request } = s.messages.promote(id);
    // What a rolled-back hub writes: its closeOrphans knows no request without a work item.
    const file = join(s.dir, "link", "work-approvals.json");
    const { requests } = JSON.parse(readFileSync(file, "utf8")) as { requests: object[] };
    const closed = {
      status: "rejected",
      decidedAt: "2026-01-02T03:04:05.000Z",
      decidedBy: { device: "hub", actor: "hub" },
      reason: "target gone: the work item no longer exists",
    };
    writeFileSync(file, JSON.stringify({ requests: requests.map((r) => ({ ...r, ...closed })) }));
    const back = s.reopen();
    back.messages.reconcile();
    expect(back.messages.get(id)).toMatchObject({ status: "promoted", requestId: request.id });
    expect(back.messages.get(id).decidedAt).toBeUndefined();
    expect(back.approvals.list({ status: "pending" })).toMatchObject([{ id: request.id, messageId: id }]);
    expect(back.approvals.get(request.id)).not.toHaveProperty("reason");
    expect(back.messages.decideMessage(id, "sent", BY).message.status).toBe("sent");
  });
});
