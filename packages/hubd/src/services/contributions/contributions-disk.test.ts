/** storeContribution: the exact bytes it writes (stored file, operator marker, _bad/ raw copy + reason), leftovers, and legacy lane contents. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentHash } from "@wolfpack/kb-store/shared";
import { storeContribution } from "./contributions.js";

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
  json: { from, denTopicId: "topic-a", change: "create", contentHash: contentHash(body), prevHash: null, domainHint: "wolfpack", summary: "Summary line.", submitted: "2026-10-01 12:00", body, origin: "crawl", sourcePath: "/src", ...extra },
});

describe("storeContribution disk bytes", () => {
  it("writes the exact file for a wolf, and the operator marker line for an operator, leaving no tmp file", () => {
    const root = mk();
    const w = storeContribution("/unused", { kind: "wolf", id: "fenrir" } as never, sub("fenrir"), root);
    const o = storeContribution("/unused", { kind: "operator", id: "boss" } as never, sub("loki", { denTopicId: "topic-b" }), root);
    expect(readFileSync(join(root, "fenrir", w.id), "utf8")).toBe("---\nfrom: fenrir\nden_topic_id: topic-a\nchange: create\ncontent_hash: sha256:bf47b974ad596371180dd5dd35666cf9d54452be0f8826dc0ecde2a11b7fd209\nprev_hash: null\ndomain_hint: wolfpack\nsource_path: /src\norigin: crawl\nsubmitted: 2026-10-01 12:00\n---\n\nSummary line.\n\nThe body.\n");
    expect(readFileSync(join(root, "loki", o.id), "utf8")).toBe("---\nfrom: loki\nsubmitter: operator\nden_topic_id: topic-b\nchange: create\ncontent_hash: sha256:bf47b974ad596371180dd5dd35666cf9d54452be0f8826dc0ecde2a11b7fd209\nprev_hash: null\ndomain_hint: wolfpack\nsource_path: /src\norigin: crawl\nsubmitted: 2026-10-01 12:00\n---\n\nSummary line.\n\nThe body.\n");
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
    expect(readFileSync(join(bad, `${sha}.raw.reason.txt`), "utf8")).toBe(`contentHash does not match the body\nsha256: ${sha}\nbytes: ${Buffer.byteLength(text)}\n`);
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
