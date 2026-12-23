/**
 * F9c-5: every den-topic reader answers the same for a migrated (focus) den as for the legacy den it came from,
 * and no source outside den.ts reaches into memory/topics itself.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDenTopics, readDenTopicStates, writeDenTopic } from "./den.js";
import { renderDenIndex } from "./den-index.js";
import { denTopicStates } from "./den-reconcile.js";
import { denLayout, writeLayoutMarker } from "./layout.js";
import { renderDenContext } from "./prompt-context.js";
import { runPromotePass } from "../consolidation/promote-pass.js";

let base: string;
let legacy: string;
let focus: string;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "focus-readers-"));
  legacy = join(base, "legacy");
  mkdirSync(join(legacy, "memory", "topics"), { recursive: true });
  const t = (id: string, extra = "") =>
    writeFileSync(
      join(legacy, "memory", "topics", `${id}.md`),
      `---\nid: ${id}\ntitle: T ${id}\nsummary: sum ${id}\nupdated: 2026-11-02 10:00\npromotable: true\n${extra}related: []\n---\n\nbody of ${id}\n`,
    );
  t("t-work", "work: work-wolfpack-Aaa1111\n");
  t("t-pack", "domain: pack\n");
  t("t-plain");
  // The focus layout written directly: each topic in its place with a `place:` line, plus the layout marker.
  focus = join(base, "focus");
  for (const [id, dir, place, extra] of [
    ["t-work", "alpha/topics", "workspace:alpha", "work: work-wolfpack-Aaa1111\n"],
    ["t-pack", "pack/topics", "pack", "domain: pack\n"],
    ["t-plain", "inbox", "inbox", ""],
  ] as const) {
    mkdirSync(join(focus, dir), { recursive: true });
    writeFileSync(
      join(focus, dir, `${id}.md`),
      `---\nid: ${id}\ntitle: T ${id}\nsummary: sum ${id}\nupdated: 2026-11-02 10:00\npromotable: true\n${extra}related: []\nplace: ${place}\n---\n\nbody of ${id}\n`,
    );
  }
  await writeLayoutMarker(focus, new Date("2026-12-03T10:00:00Z"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const brief = (den: string) =>
  readDenTopics(den)
    .map((t) => [t.id, t.title, t.summary, t.updated, t.body, t.promotable, t.work])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

describe("den topic readers over the three places", () => {
  it("the fixture is a focus den", () => {
    expect(denLayout(focus)).toBe("focus");
    expect(readdirSync(join(focus, "alpha", "topics"))).toEqual(["t-work.md"]);
  });

  it("topic list, status, index and prompt context answer the same as the legacy den", () => {
    expect(readDenTopics(focus)).toHaveLength(3);
    expect(brief(focus)).toEqual(brief(legacy));
    const status = (den: string) =>
      denTopicStates(den, undefined, "w")
        .map((s) => [s.topic.id, s.status.kind])
        .sort();
    expect(status(focus)).toEqual(status(legacy));
    expect([...readDenTopicStates(focus).keys()].sort()).toEqual([...readDenTopicStates(legacy).keys()].sort());
    renderDenIndex(legacy);
    renderDenIndex(focus);
    expect(readFileSync(join(focus, "memory", "INDEX.md"), "utf-8")).toBe(readFileSync(join(legacy, "memory", "INDEX.md"), "utf-8"));
    const ctx = (den: string) =>
      (renderDenContext(den, "w") ?? "")
        .split("\n")
        .filter((l) => l.startsWith("- "))
        .map((l) => l.replace(/^- \S*\//, "- "))
        .sort();
    expect(ctx(focus)).toHaveLength(3);
    expect(ctx(focus)).toEqual(ctx(legacy));
  });

  it("the promote pass selects the same topics", async () => {
    const run = async (den: string) => {
      const sent: string[] = [];
      await runPromotePass({
        den,
        root: join(den, ".memory", "sessions", "durable"),
        trigger: { kind: "owner" },
        now: new Date("2026-12-03T10:00:00Z"),
        promote: async (ts) => {
          sent.push(...ts.map((x) => x.id));
        },
        outcomeOf: () => ({ kind: "promoted" }) as never,
        resolveEntry: () => null,
        rewriteHeld: async () => false,
      });
      return sent.sort();
    };
    const a = await run(legacy);
    expect(a.length).toBeGreaterThan(0);
    expect(await run(focus)).toEqual(a);
  });
});

describe("a focus den", () => {
  const dup = (updated: string) => {
    const text = readFileSync(join(focus, "alpha", "topics", "t-work.md"), "utf-8")
      .replace(/updated: .*/, `updated: ${updated}`)
      .replace(/place: .*/, "place: inbox");
    writeFileSync(join(focus, "inbox", "t-work.md"), text);
  };
  it("returns a topic once when a crash mid-move left it in two places: the newest copy, else the non-inbox one", () => {
    dup("2026-11-02 10:00");
    const same = readDenTopics(focus).filter((t) => t.id === "t-work");
    expect(same.map((t) => t.place)).toEqual([{ kind: "workspace", workspace: "alpha" }]);
    dup("2026-11-05 10:00");
    expect(
      readDenTopics(focus)
        .filter((t) => t.id === "t-work")
        .map((t) => t.place),
    ).toEqual([{ kind: "inbox" }]);
    expect(readDenTopicStates(focus).get("t-work")?.place).toEqual({ kind: "inbox" }); // the state read picks the same copy
  });

  it("compares the updated stamps as times, not strings", () => {
    dup("2026-11-02T09:00"); // 09:00 is earlier than 10:00, though \T\ sorts after a space
    expect(
      readDenTopics(focus)
        .filter((t) => t.id === "t-work")
        .map((t) => t.place),
    ).toEqual([{ kind: "workspace", workspace: "alpha" }]);
    dup("2026-11-03"); // a bare date is that day at 00:00
    expect(
      readDenTopics(focus)
        .filter((t) => t.id === "t-work")
        .map((t) => t.place),
    ).toEqual([{ kind: "inbox" }]);
  });

  it("writes a topic given no place to its existing place, else to the inbox", () => {
    const topic = (id: string) => ({ id, title: id, summary: "s", updated: "2026-12-03 10:00", body: "body" });
    writeDenTopic(focus, topic("t-new"));
    expect(existsSync(join(focus, "inbox", "t-new.md"))).toBe(true);
    expect(existsSync(join(focus, "memory", "topics", "t-new.md"))).toBe(false);
    writeDenTopic(focus, topic("t-work"), { filePath: join(focus, "alpha", "topics", "t-work.md") });
    expect(readFileSync(join(focus, "alpha", "topics", "t-work.md"), "utf-8")).toContain("body");
  });
});

// Source without its comments; string and template literals are copied whole, so a glob string like a double star, slash, star is not read as a comment end.
function withoutComments(src: string): string {
  let out = "";
  for (let i = 0; i < src.length;) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== "`" && src[j] === "\n")) j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

describe("one reader of memory/topics", () => {
  it("no source outside the den helpers names memory/topics", () => {
    const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
    const SKIP = new Set(["node_modules", "dist", ".next", ".git", "__fixtures__", "docs"]);
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        if (SKIP.has(n)) return [];
        const p = join(d, n);
        let dir = false;
        try {
          dir = statSync(p).isDirectory();
        } catch {
          return [];
        }
        if (dir) return walk(p);
        return /\.(ts|tsx|mjs)$/.test(n) && !/\.(test|spec)\.[a-z]+$/.test(n) && !n.endsWith(".d.ts") ? [p] : [];
      });
    // Only checked-in sources: build output (e.g. the desktop runtime bundle CI builds before the tests) bundles the den helpers and is not a reader.
    let tracked: Set<string> | null = null;
    try {
      tracked = new Set(execFileSync("git", ["ls-files", "packages", "apps"], { cwd: REPO, encoding: "utf-8" }).split("\n").filter(Boolean));
    } catch {
      tracked = null; // no git: fall back to the walk
    }
    const files = ["packages", "apps"]
      .flatMap((d) => walk(join(REPO, d)))
      .filter((f) => {
        const r = relative(REPO, f).split("\\").join("/");
        return tracked === null ? !r.startsWith("apps/desktop/runtime/") : tracked.has(r); // no git: skip the desktop runtime bundle
      });
    // Allowed: the den helpers themselves. The crawl's own store (packages/memory/src/crawl) keeps its topics elsewhere, so none of it matches.
    const allowed = [
      join("packages", "memory", "src", "den", "den.ts"),
      join("packages", "memory", "src", "den", "layout.ts"),
      join("packages", "memory", "src", "den", "migrate.ts"),
    ];
    // "memory/topics" as a string path, a template literal or a join("memory", "topics") call (comments stripped first).
    // HTTP API routes (`/v1/wolves/:name/memory/topics`) are URLs, not den paths, and are removed first.
    const reachesIn = /memory(?:\/|\\|["'`]\s*,\s*["'`])topics/;
    const withoutRoutes = (t: string) => t.replace(/\/wolves\/[^"'`\s]*\/memory\/topics/g, "");
    const bad = files
      .map((f) => relative(REPO, f))
      .filter((f) => !allowed.includes(f))
      .filter((f) => reachesIn.test(withoutRoutes(withoutComments(readFileSync(join(REPO, f), "utf-8")))));
    expect(bad).toEqual([]);
  });
});
