import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IdSet, createLinkContributions } from "./link-contributions.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const dirOf = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-lcdisk-"));
  tmp.push(d);
  return d;
};
const mk = (dir: string, now: () => number) =>
  createLinkContributions({
    dataDir: dir,
    inboxRoot: join(dir, "in"),
    receiptsRoot: join(dir, "rc"),
    hostOf: () => "box",
    send: () => false,
    receiptPollMs: 0,
    now,
    log: () => {},
  });

describe("IdSet file", () => {
  it("add appends '{k,at}\\n' lines with mode 0600; nothing is created before the first add", () => {
    const d = dirOf();
    const f = join(d, "ids.jsonl");
    const s = new IdSet(
      f,
      100,
      1e12,
      () => 5,
      () => {},
    );
    expect(readdirSync(d)).toEqual([]);
    s.add("a");
    s.add("b");
    expect(readFileSync(f, "utf8")).toBe('{"k":"a","at":5}\n{"k":"b","at":5}\n');
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });

  it("a hand-written file loads; a garbage line is dropped by an atomic rewrite (mode 0600, no .tmp left)", () => {
    const d = dirOf();
    const f = join(d, "ids.jsonl");
    writeFileSync(f, '{"k":"a","at":1}\nnot json\n{"k":"b","at":2}\n{"k":3}\n', { mode: 0o644 });
    chmodSync(f, 0o644);
    const s = new IdSet(
      f,
      100,
      1e12,
      () => 5,
      () => {},
    );
    expect([s.has("a"), s.has("b"), s.size]).toEqual([true, true, 2]);
    expect(readFileSync(f, "utf8")).toBe('{"k":"a","at":1}\n{"k":"b","at":2}\n');
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(d)).toEqual(["ids.jsonl"]);
  });

  it("an unreadable path other than ENOENT throws", () => {
    const d = dirOf();
    mkdirSync(join(d, "ids.jsonl"));
    expect(
      () =>
        new IdSet(
          join(d, "ids.jsonl"),
          1,
          1,
          () => 5,
          () => {},
        ),
    ).toThrow();
  });
});

describe("receipts-since file", () => {
  it("a first start writes the clock as bare digits, mode 0600, no tmp", () => {
    const d = dirOf();
    mk(d, () => 1700000000000).stop();
    expect(readFileSync(join(d, "link", "receipts-since"), "utf8")).toBe("1700000000000");
    expect(statSync(join(d, "link", "receipts-since")).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(d, "link"))).toEqual(["receipts-since"]);
  });

  it("a hand-written value is kept; a corrupt one is replaced by the clock", () => {
    const d = dirOf();
    mkdirSync(join(d, "link"));
    const f = join(d, "link", "receipts-since");
    writeFileSync(f, "1000");
    mk(d, () => 2000).stop();
    expect(readFileSync(f, "utf8")).toBe("1000");
    writeFileSync(f, "abc");
    mk(d, () => 2000).stop();
    expect(readFileSync(f, "utf8")).toBe("2000");
  });
});
