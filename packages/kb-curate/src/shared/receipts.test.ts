/** Receipts read as typed, paged, per-contribution records (F9b-4): old files still read, workspaces never mix. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ContributionReceiptSchema } from "@wolfpack/protocol";
import { writeReceipt } from "../librarian/produce/commit.js";
import type { ParsedContribution } from "@wolfpack/kb-core";
import { readReceiptPage } from "@wolfpack/kb-store/shared";

const tmp = mkdtempSync(join(tmpdir(), "kb-receipts-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const roots = { kbBase: join(tmp, "kb"), opsRoot: join(tmp, "ops"), denLocal: join(tmp, "den") } as never;
const dir = join(tmp, "ops", "receipts", "ranger");

const contribution = (denTopicId: string, hex: string, domainHint: string) =>
  ({ from: "ranger", denTopicId, contentHash: `sha256:${hex.padEnd(64, "0")}`, domainHint }) as unknown as ParsedContribution;

describe("readReceiptPage", () => {
  it("one topic sent to two workspaces reads as two receipts, each naming its own workspace and decision", async () => {
    writeReceipt(
      roots,
      "ranger",
      contribution("alpha", "aaaaaaaaaa", "demo"),
      "create",
      "kb-demo-a1b2c3d",
      { route: "new", candidates: [], target: "kb-demo-a1b2c3d" },
      undefined,
      "demo",
    );
    writeReceipt(roots, "ranger", contribution("alpha", "bbbbbbbbbb", "acme"), "reject", "not knowledge for this workspace", undefined, undefined, "acme");
    const page = await readReceiptPage(dir);
    expect(page.receipts.map((r) => ContributionReceiptSchema.parse(r))).toEqual([
      {
        id: "alpha-aaaaaaaaaa",
        denTopicId: "alpha",
        hashTag: "aaaaaaaaaa",
        workspace: "demo",
        decision: "create",
        targetId: "kb-demo-a1b2c3d",
        targets: ["kb-demo-a1b2c3d"],
        processed: expect.any(String),
      },
      {
        id: "alpha-bbbbbbbbbb",
        denTopicId: "alpha",
        hashTag: "bbbbbbbbbb",
        workspace: "acme",
        decision: "reject",
        reason: "not knowledge for this workspace",
        processed: expect.any(String),
      },
    ]);
  });

  it("reads receipts written before decision and workspace existed (outcome only), taking the workspace from the handled contribution", async () => {
    mkdirSync(join(tmp, "lane", "_processed"), { recursive: true });
    writeFileSync(
      join(dir, "old-cccccccccc.md"),
      '---\nfrom: ranger\nden_topic_id: old\noutcome: merge\nprocessed: 2026-10-01 09:00\nrouting: {"route":"alias","candidates":[],"target":"kb-demo-feed001","targets":["kb-demo-feed001","kb-demo-feed002"]}\n---\n\nkb-demo-feed001\n',
    );
    writeFileSync(join(tmp, "lane", "_processed", "old-cccccccccc.md"), "---\nfrom: ranger\nden_topic_id: old\ndomain_hint: demo\n---\n\nbody\n");
    writeFileSync(
      join(dir, "held-dddddddddd.md"),
      "---\nfrom: ranger\nden_topic_id: held\noutcome: unclassified\nprocessed: 2026-10-01 09:00\n---\n\npending domain: howler\n",
    );
    const all = (await readReceiptPage(dir, { handledDir: join(tmp, "lane", "_processed") })).receipts;
    expect(all.find((r) => r.id === "old-cccccccccc")).toEqual({
      id: "old-cccccccccc",
      denTopicId: "old",
      hashTag: "cccccccccc",
      workspace: "demo",
      decision: "merge",
      targetId: "kb-demo-feed001",
      targets: ["kb-demo-feed001", "kb-demo-feed002"],
      processed: "2026-10-01 09:00",
    });
    expect(all.find((r) => r.id === "held-dddddddddd")).toMatchObject({ decision: "parked", workspace: "howler", reason: "pending domain: howler" });
  });

  it("a receipt it cannot classify reads as parked with the reason, not dropped", async () => {
    const d = join(tmp, "ops", "receipts", "alpha");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "ranger-eeeeeeeeee.md"), "---\nfrom: alpha\nden_topic_id: ranger\noutcome: bogus\n---\n\nx\n");
    writeFileSync(join(d, "ranger-ffffffffff.md"), "no frontmatter");
    const got = (await readReceiptPage(d)).receipts;
    expect(got.map((r) => [r.id, r.decision, r.reason])).toEqual([
      ["ranger-eeeeeeeeee", "parked", 'unreadable receipt: unknown outcome "bogus"'],
      ["ranger-ffffffffff", "parked", "unreadable receipt: no frontmatter"],
    ]);
  });

  it("pages in receipt-id order: each page holds `limit`, `next` continues after it, the last page has none", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    const sizes: number[] = [];
    for (let i = 0; i < 10; i++) {
      const p = await readReceiptPage(dir, { limit: 2, ...(cursor ? { cursor } : {}) });
      sizes.push(p.receipts.length);
      seen.push(...p.receipts.map((r) => r.id));
      if (!p.next) break;
      cursor = p.next;
    }
    expect(seen).toEqual(["alpha-aaaaaaaaaa", "alpha-bbbbbbbbbb", "held-dddddddddd", "old-cccccccccc"]);
    expect(sizes).toEqual([2, 2]);
  });
});
