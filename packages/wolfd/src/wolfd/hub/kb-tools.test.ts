import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KbMirror } from "@wolfpack/kb-read";
import { createKbTools } from "./kb-tools.js";

function mirrorRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "kbt-"));
  for (const d of ["alpha", "beta"]) {
    mkdirSync(join(root, d, "entries"), { recursive: true });
    writeFileSync(join(root, d, "entries", `kb-${d}-a1.md`), `---\ntitle: T\n---\nbody of ${d}`);
  }
  return root;
}
const readTool = (m: KbMirror, hub?: Parameters<typeof createKbTools>[1]) => {
  const t = createKbTools(m, hub).find((x) => x.name === "kb_read")!;
  return async (id: string) => {
    const r = await t.execute({ id } as never, {} as never);
    return { text: (r.content[0] as { text: string }).text, isError: r.isError === true };
  };
};

describe("kb_read hub fallback", () => {
  it("never asks the hub for a domain the wolf is not subscribed to", async () => {
    const calls: string[] = [];
    const spy = (async (u: string) => (calls.push(u), new Response("{}"))) as unknown as typeof fetch;
    const read = readTool(new KbMirror(mirrorRoot(), ["alpha"]), { url: "http://h", token: "t", fetch: spy });
    const r = await read("kb-beta-zzz");
    expect(calls).toEqual([]);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not one of your subscribed");
  });
  it("never asks the hub when the wolf has no subscription list", async () => {
    const calls: string[] = [];
    const spy = (async (u: string) => (calls.push(u), new Response("{}"))) as unknown as typeof fetch;
    await readTool(new KbMirror(mirrorRoot(), []), { url: "http://h", token: "t", fetch: spy })("kb-alpha-zzz");
    expect(calls).toEqual([]);
  });
  it("on a miss in a subscribed domain, fetches from the hub; a hub failure keeps the miss message", async () => {
    const ok = (async () => new Response(JSON.stringify({ id: "kb-alpha-zzz", title: "H", body: "from hub" }))) as unknown as typeof fetch;
    const got = await readTool(new KbMirror(mirrorRoot(), ["alpha"]), { url: "http://h", token: "t", fetch: ok })("kb-alpha-zzz");
    expect(got.text).toContain("from the hub");
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    const bad = await readTool(new KbMirror(mirrorRoot(), ["alpha"]), { url: "http://h", token: "t", fetch: down })("kb-alpha-zzz");
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('Entry "kb-alpha-zzz" not found in the KB mirror.');
    expect(bad.text).toContain("the hub answered HTTP 503");
  });
});

describe("kb_search", () => {
  it("passes section through and writes each hit's passage under it", async () => {
    const root = mirrorRoot();
    writeFileSync(
      join(root, "alpha", "entries", "kb-alpha-a1.md"),
      `---\ntitle: T\nsummary: Notes on how the studio runs its firing days, who loads the shelves, where the tools live, what to check before opening the lid, and which buckets stay for classes.\n---\nThe glaze is blue.`,
    );
    writeFileSync(join(root, "alpha", "entries", "kb-alpha-a2.md"), "---\ntitle: U\nsummary: note\n---\nThe glaze is red.");
    const sections = [{ sectionId: "sec-alpha-pots", title: "Pots", summary: "s", entryIds: ["kb-alpha-a1"], children: [] }];
    writeFileSync(join(root, "alpha", "_digest.json"), JSON.stringify({ sections }));
    const t = createKbTools(new KbMirror(root, ["alpha"])).find((x) => x.name === "kb_search")!;
    const r = await t.execute({ query: "glaze", section: "Pots" } as never, {} as never);
    expect((r.content[0] as { text: string }).text).toBe(
      "kb-alpha-a1 | T | Notes on how the studio runs its firing days, who loads the shelves, where the tools live, what to check before opening the lid, and which buckets stay for classes. | Pots\n  > The glaze is blue.",
    );
  });
});
