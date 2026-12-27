import { describe, expect, it } from "vitest";
import {
  LINK_PROTOCOL_VERSION,
  LINK_RELAY_CHUNK_BYTES,
  LINK_RELAY_HARD_SLACK,
  LINK_RELAY_PAUSE_HIGH,
  encodeLinkFrame,
  parseLinkFrame,
  parseThreadFrame,
  LinkWolfSchema,
} from "./link.js";
import { CommandRequestSchema } from "./schema/cards/command.js";
import { ERROR_HTTP_STATUS } from "./schema/index.js";

describe("thread frames inside relay chunks", () => {
  const block = (id: string | undefined, data: string) => `${id ? `id: ${id}\n` : ""}data: ${data}\n\n`;

  it("accepts a cursor-tagged event, a snapshot, an error and the done marker, keeping cursor and data", () => {
    const ev = parseThreadFrame(block("b1:7", JSON.stringify({ type: "text-delta", id: 7, text: "hi" })));
    expect(ev).toEqual({ ok: true, frame: { cursor: "b1:7", kind: "event", data: { type: "text-delta", id: 7, text: "hi" } } });
    const snap = parseThreadFrame(block("b1:9", JSON.stringify({ type: "snapshot", upToId: 9 })));
    expect(snap.ok && snap.frame.kind).toBe("snapshot");
    const err = parseThreadFrame(block("b1:10", JSON.stringify({ type: "error", message: "x" })));
    expect(err.ok && err.frame.kind).toBe("error");
    expect(parseThreadFrame(block(undefined, "[DONE]"))).toEqual({ ok: true, frame: { kind: "done" } });
  });

  it("rejects a malformed cursor, a missing cursor on an event, non-JSON data and data without a type", () => {
    expect(parseThreadFrame(block("b1:x", '{"type":"text-delta"}')).ok).toBe(false);
    expect(parseThreadFrame(block("nocolon", '{"type":"text-delta"}')).ok).toBe(false);
    expect(parseThreadFrame(block(undefined, '{"type":"text-delta"}')).ok).toBe(false);
    expect(parseThreadFrame(block("b1:1", "not json")).ok).toBe(false);
    expect(parseThreadFrame(block("b1:1", '{"nokind":1}')).ok).toBe(false);
  });

  it("maps machine_timeout to 504 and request_timeout to 408 on the wire", () => {
    expect(ERROR_HTTP_STATUS.machine_timeout).toBe(504);
    expect(ERROR_HTTP_STATUS.request_timeout).toBe(408);
  });
});

describe("relay flow-control frames", () => {
  it("pause and resume round-trip and need a non-empty id", () => {
    for (const t of ["pause", "resume"] as const) {
      const p = parseLinkFrame(encodeLinkFrame({ t, id: "h-7" }));
      expect(p).toEqual({ ok: true, frame: { t, id: "h-7" } });
      expect(parseLinkFrame(JSON.stringify({ t, id: "" })).ok).toBe(false);
      expect(parseLinkFrame(JSON.stringify({ t })).ok).toBe(false);
    }
  });
  it("thresholds are ordered and a chunk always fits under the pause point plus slack", () => {
    expect(LINK_RELAY_CHUNK_BYTES).toBeLessThanOrEqual(LINK_RELAY_PAUSE_HIGH);
    expect(LINK_RELAY_HARD_SLACK).toBeGreaterThan(LINK_RELAY_CHUNK_BYTES);
  });
});

describe("hello wolves: additive KB flags", () => {
  it("old shape parses with no flags; new shape keeps them; non-boolean is refused", () => {
    expect(LinkWolfSchema.parse({ name: "a" })).toEqual({ name: "a", domains: [] });
    expect(LinkWolfSchema.parse({ name: "a", librarian: true, kbReadable: false })).toMatchObject({ librarian: true, kbReadable: false });
    expect(LinkWolfSchema.safeParse({ name: "a", librarian: "yes" }).success).toBe(false);
    const hello = { t: "hello", v: 1, hostId: "box", laptop: false, wolves: [{ name: "a", domains: [], kbReadable: true }], kbRevisions: {} };
    expect(parseLinkFrame(JSON.stringify(hello)).ok).toBe(true);
  });

  it("hello carries an optional machine name", () => {
    const hello = { t: "hello", v: 1, hostId: "my-hub-wolves", laptop: false, wolves: [], kbRevisions: {} };
    const withMachine = parseLinkFrame(JSON.stringify({ ...hello, machine: "my-hub" }));
    expect(withMachine.ok && withMachine.frame).toMatchObject({ machine: "my-hub" });
    const without = parseLinkFrame(JSON.stringify(hello));
    expect(without.ok && (without.frame as { machine?: string }).machine).toBeUndefined();
  });
});

describe("command frames", () => {
  it("cmd and cmd.result round-trip; unknown kinds, bad ids and bad line counts are refused", () => {
    const cmd = { t: "cmd", id: "c-1b2e", kind: "logs.fetch", args: { service: "workerd", lines: 200 } };
    expect(parseLinkFrame(JSON.stringify(cmd))).toEqual({ ok: true, frame: cmd });
    const restart = { t: "cmd", id: "c-2", kind: "wolves.restart", args: { wolf: "alpha" } };
    expect(parseLinkFrame(JSON.stringify(restart)).ok).toBe(true);
    const key = { t: "cmd", id: "c-3", kind: "key.set", args: { slot: "anthropic" }, sealed: "AAAA" };
    expect(parseLinkFrame(JSON.stringify(key))).toEqual({ ok: true, frame: key });
    expect(parseLinkFrame(JSON.stringify({ ...cmd, kind: "rm.rf" })).ok).toBe(false);
    expect(parseLinkFrame(JSON.stringify({ ...cmd, id: "x-1" })).ok).toBe(false);
    expect(parseLinkFrame(JSON.stringify({ ...cmd, args: { service: "workerd", lines: 5000 } })).ok).toBe(false);
    const res = { t: "cmd.result", id: "c-2", ok: true, data: { restarted: [{ wolf: "alpha", wasActive: true, midReply: false }] } };
    expect(parseLinkFrame(JSON.stringify(res))).toEqual({ ok: true, frame: res });
    const fail = { t: "cmd.result", id: "c-2", ok: false, code: "restart_failed", message: "boom" };
    expect(parseLinkFrame(JSON.stringify(fail))).toEqual({ ok: true, frame: fail });
    expect(parseLinkFrame(JSON.stringify({ ...fail, code: "made_up" })).ok).toBe(false);
  });

  it("refuses extra or wrong-kind args, and accepts workerd.restart with empty args", () => {
    const f = (kind: string, args: unknown) => parseLinkFrame(JSON.stringify({ t: "cmd", id: "c-9", kind, args })).ok;
    expect(f("workerd.restart", {})).toBe(true);
    expect(f("workerd.restart", { slot: "x" })).toBe(false);
    expect(f("key.remove", { slot: "a", extra: 1 })).toBe(false);
    expect(f("logs.fetch", { service: "workerd", lines: 5, wolf: "alpha" })).toBe(false);
    expect(f("wolves.restart", { service: "workerd", lines: 5 })).toBe(false);
    expect(f("wolves.restart", {})).toBe(true);
  });

  it("refuses the removed update.apply from an older CLI or console, as a command frame and as a hub request", () => {
    expect(parseLinkFrame(JSON.stringify({ t: "cmd", id: "c-9", kind: "update.apply", args: {} })).ok).toBe(false);
    expect(CommandRequestSchema.safeParse({ kind: "update.apply" }).success).toBe(false);
  });

  it("accepts the hello of an older worker that still advertises update.apply, dropping the kind it no longer knows", () => {
    const r = parseLinkFrame(
      JSON.stringify({ t: "hello", v: 1, hostId: "box", laptop: false, wolves: [], kbRevisions: {}, commands: ["update.run", "update.apply"] }),
    );
    expect(r.ok && r.frame.t === "hello" && r.frame.commands).toEqual(["update.run"]);
  });

  it("accepts update.run only with an allowlisted component and a boolean clearFailed", () => {
    const f = (args: unknown) => parseLinkFrame(JSON.stringify({ t: "cmd", id: "c-9", kind: "update.run", args })).ok;
    expect(f({})).toBe(true);
    expect(f({ component: "workerd", clearFailed: true })).toBe(true);
    expect(f({ component: "rm -rf" })).toBe(false);
    expect(f({ component: "../x" })).toBe(false);
    expect(f({ component: "console;rm" })).toBe(false);
    expect(f({ clearFailed: "yes" })).toBe(false);
    expect(f({ component: "hubd", extra: 1 })).toBe(false);
  });

  it("accepts the unknown_service and not_found result codes", () => {
    for (const code of ["unknown_service", "not_found"]) expect(parseLinkFrame(JSON.stringify({ t: "cmd.result", id: "c-2", ok: false, code })).ok).toBe(true);
  });

  it("hello advertises commands and pubkey optionally; an old hello has neither", () => {
    const hello = { t: "hello", v: 1, hostId: "box", laptop: false, wolves: [], kbRevisions: {} };
    const old = parseLinkFrame(JSON.stringify(hello));
    expect(old.ok && (old.frame as { commands?: string[] }).commands).toBeUndefined();
    const nu = parseLinkFrame(JSON.stringify({ ...hello, commands: ["logs.fetch", "wolves.restart"], pubkey: "abc" }));
    expect(nu.ok && nu.frame).toMatchObject({ commands: ["logs.fetch", "wolves.restart"], pubkey: "abc" });
    expect(parseLinkFrame(JSON.stringify({ ...hello, commands: [7] })).ok).toBe(false);
  });
});

describe("live load capability", () => {
  const load = { cores: 4, cpuPct: 12.5, memPct: 40, memUsedMb: 1000, memTotalMb: 2500 };
  it("keeps the protocol version and accepts an old hello without liveLoad", () => {
    expect(LINK_PROTOCOL_VERSION).toBe(1);
    const old = '{"t":"hello","v":1,"hostId":"box","laptop":false,"wolves":[],"kbRevisions":{}}';
    const p = parseLinkFrame(old);
    expect(p.ok && (p.frame as { liveLoad?: boolean }).liveLoad).toBeUndefined();
    const nw = parseLinkFrame(old.replace('"laptop"', '"liveLoad":true,"laptop"'));
    expect(nw.ok && nw.frame).toMatchObject({ liveLoad: true });
  });
  it("round-trips watch and load frames and rejects an out-of-range load", () => {
    for (const f of [{ t: "watch", on: true } as const, { t: "load", load } as const]) {
      const p = parseLinkFrame(encodeLinkFrame(f));
      expect(p.ok && p.frame).toEqual(f);
    }
    expect(parseLinkFrame(JSON.stringify({ t: "load", load: { ...load, cpuPct: 140 } })).ok).toBe(false);
  });
});
