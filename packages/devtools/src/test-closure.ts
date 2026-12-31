/**
 * Import closure of test files, for the content-based cache key of `wolfpack test` and for `related` on console sources.
 * A small scanner, not a parser, built on one rule: A CACHED PASS MUST NEVER HIDE A REAL FAILURE. Whatever it cannot
 * follow with certainty is reported in `unresolved` and the caller falls back to the git-state key (slower, never wrong):
 * dynamic imports, files read by a computed or code path, `path.join` with literals, `new URL(.., import.meta.url)`,
 * `import.meta.glob`, an unparseable tsconfig, a relative or aliased import that resolves to no file, a source file the
 * tokenizer cannot read with confidence, a huge fixtures directory, a symlink out of the tree.
 *
 * What it follows: relative imports (.js→.ts, .cjs→.cts, .tsx, .d.ts), tsconfig `paths` (through `extends`), the imports
 * of vitest config/setup files. Bare imports are external (installed packages are covered by the lockfile) EXCEPT
 * workspace packages (every package.json under a pnpm-workspace.yaml glob, apps and extensions included).
 * INVARIANT for those: tests load a workspace package's BUILT output, so `closure.dist` lists its output directories
 * (declarations included) for the key to hash; a package with no built output, or whose exports/main point into `src`
 * (which would need following), is unresolved.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, normalize, relative } from "node:path";

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const EXTS = [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".mjs", ".cjs", ".jsx", ".json"];
/** Subdirectories next to a closure file whose content tests read by path. */
const DATA_DIRS = ["fixtures", "__fixtures__", "__snapshots__", "testdata"];
const MAX_DIR_FILES = 200;
const MAX_DIR_BYTES = 5 * 1024 * 1024;
const CONFIG_ENTRIES = ["vitest.config.ts", "vitest.config.mts", "vitest.setup.ts", "vitest.workspace.ts"];

interface Scan {
  specs: string[];
  setup: string[];
  data: string[];
  /** Why this file cannot be followed with certainty. */
  risks: string[];
}

export interface Closure {
  /** Root-relative code files reached, entries included, sorted. */
  files: string[];
  /** Data files (md, json, yaml, fixtures, …) named by a literal or sitting next to an entry, sorted. */
  data: string[];
  /** Root-relative built-output directories (or files) of the workspace packages imported, sorted. */
  dist: string[];
  /** Why the closure is not certain; empty when it is. */
  unresolved: string[];
}

/** One snapshot of the tree: what it has looked up once it never looks up again, so open a new one to see later changes. */
export interface Resolver {
  closure(entries: string[]): Closure;
  /** `./x`, symlinks and `..` folded into the root-relative real path. */
  canon(rel: string): string;
}

/** Strip comments, keeping strings. `ambiguous` when a string or regex did not end where a line did. */
function tokenize(src: string): { code: string; skel: string; lits: string[]; ambiguous: string } {
  let out = "";
  /** `out` with every string and template body emptied: what is left is code only. */
  let skel = "";
  /** The text of every string literal and template segment, collected as the source is read (so a multi-line template cannot swallow a later literal). */
  const lits: string[] = [];
  let ambiguous = "";
  const inner = (text: string) => {
    // strings inside a template's ${ } expressions
    for (const m of text.matchAll(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g)) lits.push(m[2]!);
  };
  const templateParts = (start: number, end: number) => {
    let seg = "";
    for (let j = start + 1; j < end;) {
      if (src[j] === "\\") {
        seg += src[j + 1] ?? "";
        j += 2;
      } else if (src[j] === "$" && src[j + 1] === "{") {
        const e = skipExpr(j + 2);
        inner(src.slice(j + 2, e - 1));
        lits.push(seg);
        seg = "";
        j = e;
      } else seg += src[j++];
    }
    lits.push(seg);
  };
  /** Index of the backtick that closes the template starting at `start` (n when unterminated); `${ }` may nest templates. */
  const skipTemplate = (start: number): number => {
    let j = start + 1;
    while (j < n) {
      const e = src[j]!;
      if (e === "\\") j += 2;
      else if (e === "`") return j;
      else if (e === "$" && src[j + 1] === "{") j = skipExpr(j + 2);
      else j++;
    }
    return n;
  };
  const skipExpr = (from: number): number => {
    let j = from;
    let depth = 1;
    while (j < n) {
      const e = src[j]!;
      if (e === "{") depth++;
      else if (e === "}" && --depth === 0) return j + 1;
      if (e === "`") j = skipTemplate(j) + 1;
      else if (e === "/" && src[j + 1] !== "/" && src[j + 1] !== "*" && "(,=:[!&|?{;".includes(src.slice(from, j).trimEnd().slice(-1))) {
        // a regex literal inside the expression (its quotes are not strings)
        j++;
        let cls = false;
        while (j < n && src[j] !== "\n" && (cls || src[j] !== "/")) {
          if (src[j] === "\\") j++;
          else if (src[j] === "[") cls = true;
          else if (src[j] === "]") cls = false;
          j++;
        }
        j++;
      } else if (e === '"' || e === "'") {
        j++;
        while (j < n && src[j] !== e && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
        j++;
      } else j++;
    }
    return n;
  };
  const at = (i: number) => `line ${src.slice(0, i).split("\n").length}`;
  let prev = ""; // last significant character
  const n = src.length;
  for (let i = 0; i < n;) {
    const c = src[i]!;
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return { code: out, skel, lits, ambiguous: `unterminated comment at ${at(i)}` };
      out += " ";
      skel += " ";
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      if (src[j] !== c) ambiguous ||= `unterminated string at ${at(i)}`;
      out += src.slice(i, j + 1);
      skel += '""';
      lits.push(src.slice(i + 1, j).replace(/\\(.)/g, "$1"));
      i = j + 1;
      prev = c;
      continue;
    }
    if (c === "`") {
      const j = skipTemplate(i);
      if (j >= n) ambiguous ||= `unterminated template at ${at(i)}`;
      out += src.slice(i, j + 1);
      skel += "``";
      templateParts(i, Math.min(j, n));
      i = j + 1;
      prev = "`";
      continue;
    }
    if (c === "/") {
      const word = /(?:^|[^\w$])(return|typeof|case|in|of|delete|void|throw)\s*$/.test(out.slice(-12));
      // `x! / y` (non-null assertion, then division) is not a regex; `!/re/.test(s)` is
      const nonNull = prev === "!" && /[\w$)\]]$/.test(out.slice(0, out.lastIndexOf("!")).trimEnd());
      if (!nonNull && (prev === "" || "(,=:[!&|?{;+-*%>~^".includes(prev) || word)) {
        let j = i + 1;
        let cls = false;
        while (j < n && src[j] !== "\n" && (cls || src[j] !== "/")) {
          if (src[j] === "\\") j++;
          else if (src[j] === "[") cls = true;
          else if (src[j] === "]") cls = false;
          j++;
        }
        if (src[j] !== "/") ambiguous ||= `unterminated regex at ${at(i)}`;
        out += src.slice(i, j + 1);
        skel += "/r/";
        i = j + 1;
        prev = "/";
        continue;
      }
    }
    out += c;
    skel += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { code: out, skel, lits, ambiguous };
}

/** A string that is a path glob: no spaces, a `*` or `{a,b}`, and a `/` or `.` in it (so prose like "**bold**" is not one). */
// Only path-glob characters count: regex source held in a string (`\s`, `(?:`, `^`, `$`) is not a glob, and a piece that starts with `/` is the tail of a path built at run time.
const isGlob = (p: string) =>
  /^[\w@.\-/*{},+~]+$/.test(p) && !p.startsWith("/") && (/\*/.test(p) || /\{[^}]*,[^}]*\}/.test(p)) && (p.includes("/") || p.includes("*."));

function scan(src: string, isConfig = false): Scan {
  const { code, skel, lits: rawLits, ambiguous } = tokenize(src);
  const risks: string[] = [];
  if (ambiguous) risks.push(`cannot be tokenized with certainty (${ambiguous})`);
  const specs = new Set<string>();
  let found = 0;
  const add = (re: RegExp, counts = true) => {
    for (const m of code.matchAll(re)) {
      specs.add(m[1]!);
      if (counts) found++;
    }
  };
  add(/\b(?:import|export)\s[^'"`;()]*?\bfrom\s*["']([^"']+)["']/g);
  add(/\bimport\s*["']([^"']+)["']/g);
  add(/\bimport\(\s*["']([^"']+)["']\s*\)/g);
  add(/\brequire\(\s*["']([^"']+)["']\s*\)/g);
  add(/\bvi\.(?:mock|doMock|importActual|importMock)\(\s*["']([^"']+)["']/g, false);
  // Guard: every `import` word (not import.meta) and `require(` in the code must have produced a specifier, or the scanner missed a form it does not know.
  const mentioned = (skel.match(/(?<![.\w$])import\b(?!\s*\.\s*meta)/g)?.length ?? 0) + (skel.match(/(?<![.\w$])require\s*\(\s*[^)\s]/g)?.length ?? 0);
  if (/\bimport\(\s*[^"'\s)]/.test(code) || /\brequire\(\s*[^"'\s)]/.test(code)) risks.push("dynamic import with a computed path");
  else if (found < mentioned) risks.push(`${mentioned} import/require mentions but only ${found} specifiers understood`);
  // A path built or read at run time (path.join, new URL(.., import.meta.url), a computed readFileSync) must still name the repo
  // file or directory it reads as a string literal somewhere in the closure: every literal is collected and, when it exists
  // in the repo, hashed (see `lits`). Literals that name nothing in the repo (tmpdir, home, arbitrary text) are ignored.
  const lits = new Set<string>();
  for (const raw of rawLits) {
    const p = raw.replace(/^\.\//, "").replace(/\/+$/, "");
    if (isGlob(p)) {
      // vitest.config/setup globs are include/exclude patterns, not files a test reads
      if (isConfig) continue;
      // elsewhere a glob reads files: hash the longest non-glob directory prefix (the walk below applies the cap)
      const segs = p.split("/");
      const prefix = segs
        .slice(
          0,
          segs.findIndex((s) => /[*{]/.test(s)),
        )
        .join("/");
      if (!prefix) risks.push(`glob "${p}" has no directory prefix to hash`);
      else if (/(^|\/)(?:\.git|node_modules)(\/|$)/.test(prefix)) risks.push(`glob "${p}" names ${prefix}, which the key cannot cover`);
      else lits.add(prefix);
      continue;
    }
    if (/(^|\/)(?:\.git|node_modules)(\/|$)/.test(p)) risks.push(`names ${p}, which the key cannot cover`);
    else if (p.length > 0 && p.length < 160 && !/^[./\\]*$/.test(p) && !/^[a-z]+:\/\//.test(p) && !p.startsWith("/") && !p.includes("\0")) lits.add(p);
  }
  if (/import\.meta\.glob/.test(code)) risks.push("import.meta.glob");
  const setup: string[] = [];
  for (const m of code.matchAll(/setupFiles\s*:\s*(\[[^\]]*\]|["'][^"']+["'])/g)) for (const s of m[1]!.matchAll(/["']([^"']+)["']/g)) setup.push(s[1]!);
  return { specs: [...specs], setup, data: [...lits], risks: [...new Set(risks)] };
}

/** JSON with comments and trailing commas (tsconfig); undefined when it cannot be read with certainty. */
function readJsonc(p: string): any {
  try {
    const t = tokenize(readFileSync(p, "utf8"));
    if (t.ambiguous) return undefined;
    return JSON.parse(t.code.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return undefined;
  }
}

const scanned = new Map<string, { text: string; scan: Scan }>();

function once<T>(fn: (key: string) => T): (key: string) => T {
  const seen = new Map<string, T>();
  return (key) => {
    if (!seen.has(key)) seen.set(key, fn(key));
    return seen.get(key)!;
  };
}

interface TsConf {
  base: string;
  paths: Record<string, string[]>;
}

export function openResolver(rootIn: string, tick?: () => void): Resolver {
  let root = rootIn;
  try {
    root = realpathSync(rootIn);
  } catch {
    /* keep */
  }
  const statOf = once((rel) => {
    try {
      // most lookups name nothing: without this each of those costs a thrown error
      return statSync(join(root, rel), { throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  });
  const isFile = (rel: string) => statOf(rel)?.isFile() === true;

  /** The root-relative real path of `rel`, and whether it left the tree. */
  const canonOf = once((rel): { rel: string; outside: boolean } => {
    const n = normalize(rel).replace(/^\.\//, "");
    try {
      const real = relative(root, realpathSync(join(root, n)));
      if (real.startsWith("..")) return { rel: n, outside: true };
      return { rel: real, outside: false };
    } catch {
      return { rel: n === "" ? "." : n, outside: false };
    }
  });

  const scanOf = once((rel): Scan | null => {
    if (!isFile(rel)) return null;
    try {
      const text = readFileSync(join(root, rel), "utf8");
      const id = join(root, rel);
      const hit = scanned.get(id);
      if (hit?.text === text) return hit.scan;
      const s = CODE.test(rel) ? scan(text, /(^|\/)vitest\.(?:config|setup|workspace)[^/]*$/.test(rel)) : { specs: [], setup: [], data: [], risks: [] };
      scanned.set(id, { text, scan: s });
      return s;
    } catch {
      return null;
    }
  });

  const tsCache = new Map<string, TsConf | null | "bad">();
  /** The effective compilerOptions.paths of a tsconfig, through `extends`. null: none; "bad": unreadable. */
  const loadTs = (rel: string, depth = 0): TsConf | null | "bad" => {
    if (!isFile(rel)) return depth ? "bad" : null;
    const hit = tsCache.get(rel);
    if (hit !== undefined) return hit;
    const j = readJsonc(join(root, rel));
    let conf: TsConf | null | "bad";
    if (!j || typeof j !== "object" || depth > 8) conf = "bad";
    else {
      const ext = typeof j.extends === "string" ? j.extends : Array.isArray(j.extends) ? j.extends[j.extends.length - 1] : undefined;
      let inherited: TsConf | null | "bad" = null;
      if (ext !== undefined) {
        if (!ext.startsWith(".")) inherited = "bad";
        else {
          const target = join(dirname(rel), ext);
          inherited = loadTs(isFile(target) ? target : `${target}.json`, depth + 1);
        }
      }
      const co = j.compilerOptions;
      if (inherited === "bad") conf = "bad";
      else if (co?.paths) conf = { base: join(dirname(rel), co.baseUrl ?? "."), paths: co.paths };
      else if (inherited && co?.baseUrl !== undefined) conf = { base: join(dirname(rel), co.baseUrl), paths: inherited.paths };
      else conf = inherited;
    }
    tsCache.set(rel, conf);
    return conf;
  };
  const pathsFor = once((dir): TsConf | null | "bad" => {
    for (let d = dir; ; d = dirname(d)) {
      const v = loadTs(join(d, "tsconfig.json"));
      if (v) return v;
      if (d === "." || d === "" || d === "/") return null;
    }
  });

  // Workspace packages: name → directory, from the globs of pnpm-workspace.yaml.
  let workspace: Map<string, string> | undefined;
  const workspaces = () => {
    if (workspace) return workspace;
    workspace = new Map();
    let globs: string[] = [];
    try {
      globs = [...readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").matchAll(/^\s*-\s*["']?([^"'\s#]+)["']?\s*$/gm)]
        .map((m) => m[1]!)
        .filter((g) => !g.startsWith("!"));
    } catch {
      /* no workspace file */
    }
    for (const g of globs) {
      const dirs = g.endsWith("/*")
        ? (() => {
            try {
              return readdirSync(join(root, g.slice(0, -2))).map((n) => join(g.slice(0, -2), n));
            } catch {
              return [];
            }
          })()
        : [g];
      for (const d of dirs) {
        const pj = readJsonc(join(root, d, "package.json"));
        if (typeof pj?.name === "string") workspace.set(pj.name, d);
      }
    }
    return workspace;
  };
  const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
  /** The built output of a workspace package: a dist path to hash, or why it cannot be known. */
  const workspaceDist = (dir: string): { dist: string[] } | { why: string } => {
    const pj = readJsonc(join(root, dir, "package.json"));
    if (!pj) return { why: `${dir}/package.json cannot be read` };
    const targets = [...strings(pj.exports), ...strings(pj.main), ...strings(pj.module), ...strings(pj.types)].map((t) => normalize(t));
    if (!targets.length) return { why: `${dir} names no entry point` };
    const dist = new Set<string>();
    for (const t of targets) {
      if (t.startsWith("..") || t.startsWith("src") || /(^|\/)src\//.test(t))
        return { why: `${dir} exports source (${t}); the source would have to be followed` };
      const first = t.split("/")[0]!;
      const p = t.includes("/") ? first : t;
      if (!existsSync(join(root, dir, p))) return { why: `${dir} has no built output (${p})` };
      dist.add(join(dir, p));
    }
    return { dist: [...dist] };
  };

  const tryFile = (base: string): string | undefined => {
    const mapped = base.replace(/\.[cm]?jsx?$/, (e) => (e === ".js" ? ".ts" : e === ".mjs" ? ".mts" : e === ".jsx" ? ".tsx" : ".cts"));
    for (const c of [base, mapped, mapped.replace(/\.ts$/, ".tsx"), mapped.replace(/\.ts$/, ".d.ts")]) if (isFile(c)) return c;
    for (const e of EXTS) if (isFile(base + e)) return base + e;
    for (const e of EXTS) if (isFile(join(base, `index${e}`))) return join(base, `index${e}`);
    return undefined;
  };

  type Res = { file: string } | { external: true; dist?: string[] } | { why: string };
  const resolveSpec = (from: string, spec: string): Res => specFrom(`${dirname(from)}\0${spec}`);
  const specFrom = once((key): Res => {
    const [dir, spec] = key.split("\0") as [string, string];
    if (spec.startsWith(".")) {
      const f = tryFile(join(dir, spec));
      return f ? { file: f } : { why: `cannot resolve "${spec}"` };
    }
    if (spec.startsWith("node:") || builtinModules.includes(spec)) return { external: true };
    const ts = pathsFor(dir);
    if (ts === "bad") return { why: `cannot resolve "${spec}": a tsconfig cannot be read` };
    if (ts) {
      for (const [pat, targets] of Object.entries(ts.paths)) {
        const star = pat.indexOf("*");
        const hit = star < 0 ? spec === pat : spec.startsWith(pat.slice(0, star)) && spec.endsWith(pat.slice(star + 1));
        if (!hit) continue;
        const mid = star < 0 ? "" : spec.slice(star, spec.length - (pat.length - star - 1));
        for (const t of targets) {
          const f = tryFile(join(ts.base, t.replace("*", mid)));
          if (f) return { file: f };
        }
        return { why: `cannot resolve "${spec}"` };
      }
    }
    const m = /^(@[^/]+\/[^/]+|[^@/#~][^/]*)(\/.*)?$/.exec(spec);
    if (!m) return { why: `cannot resolve "${spec}"` }; // "@/x", "#x", "~/x" with no tsconfig alias: unknown alias
    const pkgDir = workspaces().get(m[1]!);
    if (pkgDir === undefined) return { external: true };
    const d = workspaceDist(pkgDir);
    return "why" in d ? { why: `"${spec}": ${d.why}` } : { external: true, dist: d.dist };
  });

  /** Files under `dir` (root-relative), or undefined when there are too many or they are too big. */
  const walk = once((dir): string[] | undefined => {
    const out: string[] = [];
    let bytes = 0;
    const seen = new Set<string>();
    const rec = (d: string): boolean => {
      let names: string[];
      try {
        const real = realpathSync(join(root, d));
        if (seen.has(real)) return true;
        seen.add(real);
        names = readdirSync(join(root, d)).sort();
      } catch {
        return true;
      }
      for (const nm of names) {
        if (nm === "node_modules") continue;
        const p = join(d, nm);
        let st;
        try {
          st = statSync(join(root, p));
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          if (!rec(p)) return false;
        } else if (st.isFile()) {
          out.push(p);
          bytes += st.size;
          if (out.length > MAX_DIR_FILES || bytes > MAX_DIR_BYTES) return false;
        }
      }
      return true;
    };
    return rec(dir) ? out : undefined;
  });

  const linksOf = once((f) => {
    const out = { code: [] as string[], data: [] as string[], dist: [] as string[], unresolved: [] as string[] };
    const s = scanOf(f)!;
    for (const r of s.risks) out.unresolved.push(`${f}: ${r}`);
    for (const spec of s.specs) {
      const r = resolveSpec(f, spec);
      if ("file" in r) (CODE.test(r.file) ? out.code : out.data).push(r.file);
      else if ("why" in r) out.unresolved.push(`${f}: ${r.why}`);
      else out.dist.push(...(r.dist ?? []));
    }
    for (const lit of s.setup)
      for (const cand of [join(dirname(f), lit), lit])
        if (!lit.startsWith("/")) {
          const hit = tryFile(cand);
          if (hit) {
            out.code.push(hit);
            break;
          }
        }
    return out;
  });

  interface Named {
    n: number;
    lit: string;
    cand: string;
    dir: boolean;
  }
  const caseBlindNamesIn = once((dir) => {
    try {
      return new Set(readdirSync(join(root, dir)).map((n) => n.toLowerCase()));
    } catch {
      return undefined;
    }
  });
  const literalsOf = once((f) =>
    scanOf(f)!.data.map((lit) => ({ lit, head: normalize(lit) === lit && !lit.startsWith(".") ? lit.split("/", 1)[0]! : undefined })),
  );
  const namedByBase = new Map<string, Map<string, Named[]>>();
  const namedFrom = (f: string, base: string): Named[] => {
    let byFile = namedByBase.get(base);
    if (!byFile) namedByBase.set(base, (byFile = new Map()));
    let out = byFile.get(f);
    if (out) return out;
    out = [];
    const under = base === "." ? "" : `${base}/`;
    for (const [n, { lit, head }] of literalsOf(f).entries()) {
      if (head !== undefined && /^[ -~]*$/.test(head) && caseBlindNamesIn(base)?.has(head.toLowerCase()) === false) continue;
      const cand = head !== undefined ? under + lit : join(base, lit);
      if (cand.startsWith("..")) continue;
      const st = statOf(cand);
      if (st?.isFile() || st?.isDirectory()) out.push({ n, lit, cand, dir: st.isDirectory() });
    }
    byFile.set(f, out);
    return out;
  };

  const dataDirs = once((d) => DATA_DIRS.map((sub) => join(d, sub)).filter((dir) => existsSync(join(root, dir))));

  const entryFiles = once((dir) => {
    let names: string[] = [];
    try {
      names = readdirSync(join(root, dir));
    } catch {
      /* gone */
    }
    const data = names.filter((n) => !CODE.test(n) && isFile(join(dir, n))).map((n) => join(dir, n));
    const configs: string[] = [];
    for (let d = dir; ; d = dirname(d)) {
      for (const c of CONFIG_ENTRIES) if (isFile(join(d, c))) configs.push(join(d, c));
      if (d === "." || d === "" || d === "/") break;
    }
    return { data, configs };
  });

  return {
    canon: (rel) => canonOf(rel).rel,
    closure(entriesIn) {
      const files = new Set<string>();
      const data = new Set<string>();
      const dist = new Set<string>();
      const unresolved = new Set<string>();
      const entries = entriesIn.map((e) => canonOf(e).rel);
      const stack = [...entries];
      const dirs = new Set<string>();
      const seenLit = new Set<string>();
      // vitest runs with the repo root as cwd, the console's tsx run with apps/console: literals are read from either
      const cwds = entries.some((e) => e.startsWith("apps/console/")) ? ["apps/console"] : [];
      const entryDirs = entries.map((e) => dirname(e));
      for (const dir of entryDirs) {
        const near = entryFiles(dir);
        near.data.forEach((d) => data.add(d));
        stack.push(...near.configs);
      }
      while (stack.length) {
        tick?.();
        const raw = stack.pop()!;
        const c = canonOf(raw);
        if (c.outside) {
          unresolved.add(`${raw}: symlink to a file outside the tree`);
          continue;
        }
        const f = c.rel;
        if (files.has(f)) continue;
        if (!scanOf(f)) {
          unresolved.add(`${f}: cannot be read`);
          continue;
        }
        files.add(f);
        dirs.add(dirname(f));
        const links = linksOf(f);
        for (const u of links.unresolved) unresolved.add(u);
        for (const d of links.data) data.add(d);
        for (const d of links.dist) dist.add(d);
        for (const d of links.code) stack.push(d);
        const bases = [...new Set([dirname(f), ...entryDirs, ".", ...cwds])];
        const hits = bases.flatMap((b) => namedFrom(f, b)).sort((a, b) => a.n - b.n);
        for (const { lit, cand, dir } of hits) {
          if (seenLit.has(cand)) continue;
          seenLit.add(cand);
          if (!dir) {
            if (CODE.test(cand)) stack.push(cand); // a script named by a literal: follow its imports
            else if (/\.(?:sh|bash|zsh|py|rb|pl|command)$/.test(cand))
              unresolved.add(`${f}: "${lit}" names ${cand}, a script whose own reads cannot be followed`);
            else data.add(cand);
          } else {
            const list = walk(cand);
            if (!list) unresolved.add(`${f}: "${lit}" names ${cand}, which holds more than ${MAX_DIR_FILES} files or ${MAX_DIR_BYTES >> 20} MB`);
            else list.forEach((p) => data.add(p));
          }
        }
      }
      for (const d of dirs) {
        for (const dir of dataDirs(d)) {
          const list = walk(dir);
          if (!list) unresolved.add(`${dir}: more than ${MAX_DIR_FILES} files or ${MAX_DIR_BYTES >> 20} MB`);
          else list.forEach((p) => data.add(p));
        }
      }
      return { files: [...files].sort(), data: [...data].sort(), dist: [...dist].sort(), unresolved: [...unresolved].sort() };
    },
  };
}

/** A file's content, undefined when deleted; else throws (also a dangling symlink), so no stored pass can match. */
export function readIfPresent(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch (err) {
    if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
    throw err;
  }
}

/** The file names a git command lists. NUL-separated (`-z`): without it git quotes unusual names. Throws on a name that is not UTF-8 unless `strict` is off. */
export function gitNames(root: string, args: string[], strict = true): string[] {
  const out = execFileSync("git", [...args, "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
  if (strict && out.includes("\uFFFD")) throw new Error("a file name is not UTF-8");
  return out.split("\0").filter(Boolean);
}

/** Content hash of root-relative files (deleted ones count as "gone"). */
export function hashFiles(root: string, files: string[], tick?: () => void): string {
  const h = createHash("sha256");
  for (const f of files) {
    tick?.();
    h.update(`${f}\0`);
    h.update(readIfPresent(join(root, f)) ?? "gone");
    h.update("\0");
  }
  return h.digest("hex");
}

/** Tracked and untracked (not ignored) files matching `re`, root-relative. */
export function listFiles(root: string, re: RegExp, strict = true): string[] {
  const names = gitNames(root, ["ls-files", "--cached", "--others", "--exclude-standard"], strict);
  return [...new Set(names.filter((f) => re.test(f) && existsSync(join(root, f))))].sort();
}

/** The console's test files (apps/console/src and apps/console/scripts, next to their sources; run with tsx --test). */
export const consoleTestFiles = (root: string, strict = true) => listFiles(root, /^apps\/console\/(src|scripts)\/.+\.test\.[cm]?[jt]sx?$/, strict);

/** The test files (among `candidates`) whose closure holds one of `files`, with the union of their closures. */
export function relatedTests(root: string, files: string[], candidates: string[], r: Resolver = openResolver(root)): { tests: string[]; closure: Closure } {
  const want = new Set(files.map((f) => r.canon(f)));
  const tests: string[] = [];
  const all = new Set<string>();
  const data = new Set<string>();
  const dist = new Set<string>();
  const unresolved = new Set<string>();
  for (const t of candidates) {
    const c = r.closure([t]);
    if (!c.files.some((f) => want.has(f)) && !c.data.some((f) => want.has(f))) continue;
    tests.push(t);
    c.files.forEach((f) => all.add(f));
    c.data.forEach((f) => data.add(f));
    c.dist.forEach((f) => dist.add(f));
    c.unresolved.forEach((u) => unresolved.add(u));
  }
  return { tests, closure: { files: [...all].sort(), data: [...data].sort(), dist: [...dist].sort(), unresolved: [...unresolved].sort() } };
}
