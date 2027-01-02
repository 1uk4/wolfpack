import type { Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve as abs, sep } from "node:path";
import { workspaceRulesSection } from "@wolfpack/prompts";
import { workspace } from "../adapters/workspace.js";
import type { WorkspaceInstructions } from "./workspace-instructions.js";

const { workspaceOfPath, parseWorkspaceFile, gitRaw } = workspace();
const YAML = "workspace.yaml";
const TTL = 60_000;
const RETRY = 5_000;
const AT_ONCE = 8;
const KEEP = 10 * 60_000;
const UNREAD = "\0unread";

const codeOf = (e: unknown) => (e as { code?: string } | null)?.code;
const absent = (e: unknown): undefined => {
  if (codeOf(e) === "ENOENT" || codeOf(e) === "ENOTDIR") return undefined;
  throw e;
};
const unreadable = (e: unknown): [] => {
  if (codeOf(e) === "EACCES" || codeOf(e) === "EPERM") return [];
  throw e;
};

const real = async (p: string): Promise<string> => {
  try {
    return await realpath(p);
  } catch (e) {
    absent(e);
    const up = dirname(p);
    return up === p ? p : join(await real(up), basename(p));
  }
};
const within = (p: string, base: string) => p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);
const statOf = (p: string) => stat(p).catch(absent);

const git = async (cwd: string, args: string[]): Promise<string | undefined> => {
  const r = await gitRaw(cwd, args, { timeoutMs: 5000, noOptionalLocks: true });
  if (r.code === 0) return r.stdout.toString("utf8").trim();
  if (args[0] === "remote" && r.code === 2) return undefined;
  throw new Error(`git ${args[0]} failed (${r.code})`);
};

const originKey = async (from: string): Promise<string | undefined> => {
  const url = await git(from, ["remote", "get-url", "origin"]);
  if (!url) return undefined;
  const remote = /^[a-z+]+:\/\/(?<!file:\/\/)(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.*)$/i.exec(url) ?? /^(?:[^/@:]+@)?([^/:]{2,}):(?!\/\/)(.*)$/.exec(url);
  if (!remote) return real(abs(from, url.replace(/^file:\/\//, "")));
  return `remote:${remote[1]}/${remote[2]!.replace(/\/+$/, "").replace(/\.git$/, "")}`.toLowerCase();
};

interface Repo {
  at: string;
  common: string;
}
const mainOf = (common: string, top: string) => (basename(common) === ".git" ? dirname(common) : top);
const repoKeys = async (r: Repo, origin: string | undefined): Promise<string[]> => {
  return [r.common, mainOf(r.common, r.common), ...(origin ? [origin] : [])];
};

const checkoutOf = async (dir: string): Promise<(Repo & { main: string }) | undefined> => {
  for (let at = dir; !(await statOf(join(at, ".git"))); at = dirname(at)) if (dirname(at) === at) return undefined;
  const out = (await git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]))?.split("\n") ?? [];
  if (out.length !== 2 || !out.every((l) => isAbsolute(l))) throw new Error("git cannot read this checkout");
  const top = await real(out[0]!);
  const common = await real(out[1]!);
  return { at: top, common, main: mainOf(common, top) };
};

const nameIn = async (dir: string): Promise<string | undefined> => {
  let text: string;
  try {
    text = await readFile(join(dir, YAML), "utf8");
  } catch (e) {
    return codeOf(e) === "ENOENT" || codeOf(e) === "ENOTDIR" ? undefined : UNREAD;
  }
  try {
    return parseWorkspaceFile(text).name;
  } catch {
    return "";
  }
};
const namedAt = async (from: string): Promise<string | undefined> => {
  for (let dir = from; ; dir = dirname(dir)) {
    const name = await nameIn(dir);
    if (name !== undefined) return name;
    if (dirname(dir) === dir || (await statOf(join(dir, ".git")))) return undefined;
  }
};

const subdirs = async (dir: string): Promise<string[]> => {
  const entries: Dirent[] = (await readdir(dir, { withFileTypes: true }).catch(absent)) ?? [];
  return entries
    .filter((e) => e.isDirectory() && e.name !== ".git")
    .map((e) => join(dir, e.name))
    .sort();
};
const repoAt = async (dir: string): Promise<Repo | undefined> => {
  const dot = await statOf(join(dir, ".git"));
  if (dot?.isDirectory()) return { at: dir, common: await real(join(dir, ".git")) };
  if (dot) {
    const to = /^gitdir:\s*(.+?)\s*$/m.exec((await readFile(join(dir, ".git"), "utf8").catch(absent)) ?? "")?.[1];
    return to ? { at: dir, common: await real(abs(dir, to.replace(/[\\/]worktrees[\\/][^\\/]+$/, ""))) } : undefined;
  }
  return (await statOf(join(dir, "HEAD"))) && (await statOf(join(dir, "objects"))) ? { at: dir, common: dir } : undefined;
};
const reposIn = async (dir: string, depth: number): Promise<Repo[]> => {
  const own = await repoAt(dir).catch((e: unknown) => void unreadable(e));
  if (own && depth > 0) return [own];
  const below: Repo[] = [];
  for (const d of depth < 2 ? await subdirs(dir).catch(unreadable) : []) below.push(...(await reposIn(d, depth + 1)));
  return [...(own ? [own] : []), ...below];
};

export interface RulesScopeOptions {
  hostId: string;
  hostDir: string;
  root: string;
  wolfHome: string;
  den: string;
  wolfName: string;
  wi: WorkspaceInstructions | undefined;
  watch(id: string): Promise<void>;
}

interface Found {
  id: string | undefined;
  saw?: string[];
}

export function createRulesScope(o: RulesScopeOptions) {
  const scanRoot = async () => {
    const found: { name: string; dir: string; keys: Set<string> }[] = [];
    let partial = false;
    for (const dir of await subdirs(await real(o.root))) {
      let name = await nameIn(dir);
      if (name === undefined) {
        const subs = await subdirs(dir).catch(unreadable);
        const own = subs.find((d) => basename(d) === o.wolfName);
        for (const sub of own ? [own, ...subs] : subs) if ((name = await nameIn(sub)) !== undefined) break;
      }
      if (name === undefined) continue;
      const repos = await reposIn(dir, 0);
      const keys: string[] = [];
      for (let i = 0; i < repos.length; i += AT_ONCE) {
        const some = repos.slice(i, i + AT_ONCE).map(async (r) => repoKeys(r, await originKey(r.at).catch(() => void (partial = true))));
        keys.push(...(await Promise.all(some)).flat());
      }
      found.push({ name, dir, keys: new Set(keys) });
    }
    return { found, partial };
  };
  let scanned: { found: ReturnType<typeof scanRoot>; until: number } | undefined;
  const scan = () => {
    if (!scanned || Date.now() >= scanned.until) {
      scanned = { found: scanRoot(), until: Date.now() + TTL };
      scanned.found.catch(() => (scanned = undefined));
    }
    return scanned.found;
  };
  let hostKeys: Promise<string[]> | undefined;
  const hostRepo = () => {
    hostKeys ??= real(o.hostDir)
      .then(checkoutOf)
      .then(async (r) => (r ? repoKeys(r, await originKey(r.at)) : []));
    hostKeys.catch(() => (hostKeys = undefined));
    return hostKeys;
  };

  const resolve = async (at: string): Promise<Found> => {
    const dir = await real(at);
    const [repo, host, { found, partial }, hostDir, den, wolfHome] = await Promise.all([
      checkoutOf(dir),
      hostRepo(),
      scan(),
      real(o.hostDir),
      real(o.den),
      real(o.wolfHome),
    ]);
    const claims = new Set<string>();
    for (const p of repo ? [dir, repo.main] : [dir]) {
      const placed = workspaceOfPath(found, p);
      if (placed !== undefined) claims.add(placed);
    }
    for (const p of repo ? [repo.at, repo.main] : [dir]) {
      const named = await namedAt(p);
      if (named !== undefined) claims.add(named);
    }
    const unread = (): string[] => (claims.add(UNREAD), []);
    const keys = repo
      ? await originKey(repo.at)
          .then((origin) => repoKeys(repo, origin))
          .catch(unread)
      : [];
    for (const w of found) if (keys.some((k) => w.keys.has(k))) claims.add(w.name);
    const inDen = within(dir, den) && (!repo || within(den, repo.at));
    if (dir === hostDir || dir === wolfHome || inDen || keys.some((k) => host.includes(k))) claims.add(o.hostId);
    if (claims.delete(UNREAD)) return { id: "", saw: [...claims] };
    if (claims.size) return { id: claims.size === 1 ? [...claims][0] : "" };
    const id = within(repo ? repo.main : dir, hostDir) ? o.hostId : undefined;
    return partial && repo ? { id, saw: [] } : { id };
  };

  type Good = { id: string | undefined; at: number };
  const seen = new Map<string, { id: string | undefined; until: number; good: Good | undefined }>();

  const inFlight = new Map<string, Promise<void>>();
  const lookUp = async (at: string): Promise<void> => {
    let hit = seen.get(at);
    if (!hit || Date.now() >= hit.until) {
      const { id, saw } = await resolve(at).catch((): Found => ({ id: "", saw: [] }));
      const now = Date.now();
      const kept = hit?.good && now - hit.good.at < KEEP && saw?.every((c) => c === hit?.good?.id) ? hit.good : undefined;
      const good = saw ? kept : id === "" ? undefined : { id, at: now };
      hit = { id: kept ? kept.id : id, until: now + (id === "" ? RETRY : TTL), good };
      seen.set(at, hit);
    }
    if (hit.id) await o.watch(hit.id);
  };
  const prepare = async (...paths: (string | undefined)[]): Promise<void> => {
    for (const at of paths) {
      if (at === undefined) continue;
      let shared = inFlight.get(at);
      if (!shared) {
        shared = lookUp(at).finally(() => inFlight.delete(at));
        inFlight.set(at, shared);
      }
      await shared;
    }
  };
  const of = (at: string): { rules?: string | null; rulesFrom?: { id: string; stale?: boolean } } => {
    const hit = seen.get(at);
    const id = hit ? hit.id : "";
    if (id === undefined || !o.wi) return {};
    const s = o.wi.snapshot(id);
    const from = { id: id || "(undetermined)", stale: s.stale };
    if (s.denied || (s.source === "none" && !s.gone)) return { rules: null, rulesFrom: from };
    return s.rules ? { rules: s.rules, rulesFrom: from } : {};
  };

  return {
    prepare,
    of,
    idAt: (at: string): string | undefined => seen.get(at)?.id,
    key(watched: readonly string[]): unknown[] {
      const owned = watched.map((id) => {
        const s = o.wi?.snapshot(id);
        return [id, s?.rules, s?.source === "none" && !s.gone, s?.denied];
      });
      return [owned, [...seen].map(([at, v]) => [at, v.id])];
    },
    async section(at: string): Promise<string | undefined> {
      await prepare(at);
      const r = of(at);
      return r.rules === undefined ? undefined : workspaceRulesSection(r.rules, r.rulesFrom?.id);
    },
  };
}
