/** storeContribution: the exact bytes it writes (stored file, operator marker, _bad/ raw copy + reason), leftovers, and legacy lane contents. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentHash } from "@wolfpack/kb-store/shared";
import { stageContributions, storeContribution, sweepStagedContributions } from "./contributions.js";

const dirs: string[] = [];
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-contrib-disk-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const body = "The body.";
const sub = (from: string, extra: Record<string, unknown> = {}) => ({
  text: "",
  json: {
    from,
    denTopicId: "topic-a",
    change: "create",
    contentHash: contentHash(body),
    prevHash: null,
    domainHint: "wolfpack",
    summary: "Summary line.",
    submitted: "2026-10-01 12:00",
    body,
    origin: "crawl",
    sourcePath: "/src",
    ...extra,
  },
});

describe("storeContribution disk bytes", () => {
  it("writes the exact file for a wolf, and the operator marker line for an operator, leaving no tmp file", () => {
    const root = mk();
    const w = storeContribution("/unused", { kind: "wolf", id: "fenrir" } as never, sub("fenrir"), root);
    const o = storeContribution("/unused", { kind: "operator", id: "boss" } as never, sub("loki", { denTopicId: "topic-b" }), root);
    expect(readFileSync(join(root, "fenrir", w.id), "utf8")).toBe(
      "---\nfrom: fenrir\nden_topic_id: topic-a\nchange: create\ncontent_hash: sha256:bf47b974ad596371180dd5dd35666cf9d54452be0f8826dc0ecde2a11b7fd209\nprev_hash: null\ndomain_hint: wolfpack\nsource_path: /src\norigin: crawl\nsubmitted: 2026-10-01 12:00\n---\n\nSummary line.\n\nThe body.\n",
    );
    expect(readFileSync(join(root, "loki", o.id), "utf8")).toBe(
      "---\nfrom: loki\nsubmitter: operator\nden_topic_id: topic-b\nchange: create\ncontent_hash: sha256:bf47b974ad596371180dd5dd35666cf9d54452be0f8826dc0ecde2a11b7fd209\nprev_hash: null\ndomain_hint: wolfpack\nsource_path: /src\norigin: crawl\nsubmitted: 2026-10-01 12:00\n---\n\nSummary line.\n\nThe body.\n",
    );
    expect(w.id).toBe("topic-a-bf47b974ad.md");
    expect(readdirSync(join(root, "fenrir"))).toEqual([w.id]);
    expect(readdirSync(join(root, "loki"))).toEqual([o.id]);
  });

  it("quarantines a rejected body as _bad/<sha256>.raw plus .reason.txt, exact bytes, no tmp left", () => {
    const root = mk();
    const j = sub("fenrir", { contentHash: "sha256:" + "0".repeat(64) }).json;
    const text = JSON.stringify(j);
    const s = { text, json: j };
    expect(() => storeContribution("/unused", { kind: "wolf", id: "fenrir" } as never, s, root)).toThrow(/malformed contribution/);
    const sha = createHash("sha256").update(text, "utf-8").digest("hex");
    const bad = join(root, "fenrir", "_bad");
    expect(readdirSync(bad).sort()).toEqual([`${sha}.raw`, `${sha}.raw.reason.txt`]);
    expect(readFileSync(join(bad, `${sha}.raw`), "utf8")).toBe(text);
    expect(readFileSync(join(bad, `${sha}.raw.reason.txt`), "utf8")).toBe(
      `contentHash does not match the body\nsha256: ${sha}\nbytes: ${Buffer.byteLength(text)}\n`,
    );
    expect(readdirSync(join(root, "fenrir")).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("a hand-written legacy lane (stored file, _processed copy) makes the same submission a duplicate and is left untouched", () => {
    const root = mk();
    const first = storeContribution("/unused", { kind: "wolf", id: "fenrir" } as never, sub("fenrir"), root);
    const lane = join(root, "fenrir");
    const legacy = "legacy hand-written\n";
    mkdirSync(join(lane, "_processed"), { recursive: true });
    writeFileSync(join(lane, "_processed", first.id), legacy);
    rmSync(join(lane, first.id));
    const again = storeContribution("/unused", { kind: "wolf", id: "fenrir" } as never, sub("fenrir"), root);
    expect(again).toEqual({ id: first.id, wolf: "fenrir", duplicate: true });
    expect(readFileSync(join(lane, "_processed", first.id), "utf8")).toBe(legacy);
    expect(existsSync(join(lane, first.id))).toBe(false);
  });
});

describe("stageContributions", () => {
  const op = { kind: "operator", id: "boss" } as never;
  const set = () => [sub("loki", { denTopicId: "topic-b" }), sub("loki", { denTopicId: "topic-c" })];

  it("delivers a staged set with the same lane contents as an unstaged one and leaves no tmp file", async () => {
    const plain = mk();
    const staged = mk();
    for (const s of set()) storeContribution("/unused", op, s, plain);
    const st = await stageContributions("/unused", op, set(), staged);
    expect(readdirSync(join(staged, "loki")).every((f) => f.endsWith(".tmp"))).toBe(true); // hidden, never *.md
    for (const s of set()) storeContribution("/unused", op, s, staged, undefined, undefined, { files: st.files });
    st.discard();
    const names = readdirSync(join(plain, "loki")).sort();
    expect(readdirSync(join(staged, "loki")).sort()).toEqual(names);
    for (const n of names) expect(readFileSync(join(staged, "loki", n), "utf8")).toBe(readFileSync(join(plain, "loki", n), "utf8"));
  });

  it("removes every staged file when the write fails or never runs, and a set that cannot be staged falls back to the plain write", async () => {
    const root = mk();
    const st = await stageContributions("/unused", op, set(), root);
    st.discard();
    expect(readdirSync(join(root, "loki"))).toEqual([]);
    const bad = [sub("loki", { denTopicId: "topic-b" }), sub("loki", { denTopicId: "topic-c", contentHash: "sha256:" + "0".repeat(64) })];
    const st2 = await stageContributions("/unused", op, bad, root);
    expect(readdirSync(join(root, "loki")).filter((f) => f.endsWith(".tmp"))).toEqual([]); // the first one's tmp was cleaned up
    expect(() => storeContribution("/unused", op, bad[1]!, root, undefined, undefined, { files: st2.files })).toThrow(/malformed/);
    st2.discard();
    expect(readdirSync(join(root, "loki")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("sweepStagedContributions", () => {
  it("removes hidden staged tmp files older than the age limit and nothing else", async () => {
    const root = mk();
    const lane = join(root, "loki");
    mkdirSync(lane, { recursive: true });
    const old = join(lane, ".topic-a-0123456789.md.deadbeef.tmp");
    const fresh = join(lane, ".topic-b-0123456789.md.cafef00d.tmp");
    const real = join(lane, "topic-c-0123456789.md");
    for (const f of [old, fresh, real]) writeFileSync(f, "x");
    const t = Date.now();
    utimesSync(old, (t - 20 * 60_000) / 1000, (t - 20 * 60_000) / 1000);
    expect(await sweepStagedContributions(root, t, 10 * 60_000)).toBe(1);
    expect(readdirSync(lane).sort()).toEqual([".topic-b-0123456789.md.cafef00d.tmp", "topic-c-0123456789.md"]);
  });
});
