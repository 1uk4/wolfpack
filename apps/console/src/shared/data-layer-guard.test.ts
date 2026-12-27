// wolfpack-test: no-cache
// Guards of the data layer (decision 0105): React Query lives only in the service layer, views reach the hub only through a system's hooks, and the
// service layer holds no per-view state (the two-pane rule). NOT_YET_MIGRATED is the escape hatch for a system that cannot move yet; a name whose
// system already passes fails the test.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../src");

/** Systems allowed to load data with the old loaders or the runtime client outside their service and hooks. Empty: every system is migrated. */
const NOT_YET_MIGRATED: readonly string[] = [];

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === "testing" || n === "__fixtures__") return [];
    return statSync(p).isDirectory() ? files(p) : /\.test\.tsx?$/.test(n) ? [] : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
const ALL = files(SRC).map((p) => ({ path: relative(SRC, p), text: readFileSync(p, "utf8") }));
const SYSTEMS = readdirSync(join(SRC, "systems")).filter((n) => statSync(join(SRC, "systems", n)).isDirectory());

const systemOf = (path: string): string | null => /^systems\/([^/]+)\//.exec(path)?.[1] ?? null;
const inDataLayer = (path: string): boolean => path.startsWith("shared/query/") || /^systems\/[^/]+\/(service|hooks)\.tsx?$/.test(path);
/** A system's data seam: service.ts and hooks.ts. Everything else in a system (views, model, the api/ barrel, links, the manifest) must not fetch. */
const isSeam = (path: string): boolean => /^systems\/[^/]+\/(service|hooks)\.tsx?$/.test(path);
/** Comments name calls too (\`api.kb.x()\` in a doc line); only code counts. */
const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const isView = (path: string): boolean => /^systems\/[^/]+\/views\//.test(path);

/** What a file outside the seam must not do: call the SDK, reach the runtime client, or use the old loaders. */
const DATA_ACCESS =
  /\bclient\.api\b|\buseRuntime\(\)\.client|\bapi\.[a-z]+\.[A-Za-z]+\(|shared\/app\/use-load"|shared\/app\/use-action"|\buseLoad\(|\buseAction\(/;
const breaksRule = (f: { path: string; text: string }): boolean => systemOf(f.path) !== null && !isSeam(f.path) && DATA_ACCESS.test(code(f.text));
/** The frame (shell and chat bar) has one data seam, shell/frame-data.ts (its hooks file); everything else there takes data through it or through shared/query. */
const inFrame = (path: string): boolean => path.startsWith("shared/shell/") || path.startsWith("shared/chat-bar/");
const FRAME_DATA_ACCESS = /\bclient\.api\b|\buseRuntime\(\)\.client|\buseLoad\(|\buseAction\(/;

describe("data layer guards", () => {
  it("React Query is imported only by shared/query and a system's service.ts and hooks.ts", () => {
    const bad = ALL.filter((f) => !inDataLayer(f.path) && /@tanstack\/(react-query|query-persist-client-core)/.test(f.text)).map((f) => f.path);
    assert.deepEqual(bad, []);
  });

  it("raw query keys and useQuery/useMutation calls stay in the data layer", () => {
    const bad = ALL.filter((f) => !inDataLayer(f.path) && /\b(useQuery|useMutation|useInfiniteQuery|useQueryClient|queryKey)\b/.test(f.text)).map(
      (f) => f.path,
    );
    assert.deepEqual(bad, []);
  });

  it("outside a system's service and hooks, a migrated system calls no SDK client and no old loader", () => {
    const bad = ALL.filter((f) => !NOT_YET_MIGRATED.includes(systemOf(f.path) ?? "") && breaksRule(f)).map((f) => f.path);
    assert.deepEqual(bad, []);
  });

  it("the not-yet-migrated list names real systems that still break the rule, so migrating one removes it", () => {
    const unknown = NOT_YET_MIGRATED.filter((s) => !SYSTEMS.includes(s));
    assert.deepEqual(unknown, [], "a name in NOT_YET_MIGRATED is not a system");
    const clean = NOT_YET_MIGRATED.filter((s) => !ALL.some((f) => systemOf(f.path) === s && breaksRule(f)));
    assert.deepEqual(clean, [], "these systems pass already: delete them from NOT_YET_MIGRATED");
  });

  it("outside the frame's data seam (shell/frame-data.ts), the shell and the chat bar call no SDK client and no old loader", () => {
    const bad = ALL.filter((f) => inFrame(f.path) && f.path !== "shared/shell/frame-data.ts" && FRAME_DATA_ACCESS.test(code(f.text))).map((f) => f.path);
    assert.deepEqual(bad, []);
  });

  it("the old loaders (use-load, use-action) are gone: nothing imports them", () => {
    const bad = ALL.filter((f) => /app\/use-(load|action)["']/.test(f.text)).map((f) => f.path);
    assert.deepEqual(bad, []);
  });

  it("views never import their system's service: they go through hooks", () => {
    const bad = ALL.filter((f) => isView(f.path) && /from\s+["']\.\.\/service["']|from\s+["']\.\.\/\.\.\/[a-z-]+\/service["']/.test(f.text)).map((f) => f.path);
    assert.deepEqual(bad, []);
  });

  it("a service imports neither react nor the runtime: it takes the api as a parameter", () => {
    const bad = ALL.filter(
      (f) => /^systems\/[^/]+\/service\.ts$/.test(f.path) && /from\s+["']react(-dom)?["']|\buseRuntime\b|shared\/app\/app["']/.test(f.text),
    ).map((f) => f.path);
    assert.deepEqual(bad, []);
  });

  it("services and hooks never read the route or location, and keep no module-level state (two panes mount the same system twice)", () => {
    const seam = ALL.filter((f) => /^systems\/[^/]+\/(service|hooks)\.tsx?$/.test(f.path));
    const route = seam.filter((f) => /\blocation\b|\bhashRoute\b|\buseRoute\b|\buseHashQuery\b|\buseHashPath\b|route-seam/.test(f.text)).map((f) => f.path);
    assert.deepEqual(route, [], "services and hooks take ids as parameters; only views read the route");
    const state = seam
      .filter((f) => /^(let|var)\s/m.test(f.text) || /^(export\s+)?const\s+\w+\s*=\s*new\s+(Map|Set|WeakMap)\b/m.test(f.text))
      .map((f) => f.path);
    assert.deepEqual(state, [], "no module-level mutable state in a service or hooks file");
  });
});
