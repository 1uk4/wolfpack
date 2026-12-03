/**
 * CLI configuration — reads from ~/.wolfpack/config.yaml
 *
 * Stores host connections, API keys, and preferences.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parse as yamlParse, parseDocument, stringify as yamlStringify } from "yaml";
import type { PackModels } from "@wolfpack/engine";

export interface HostEntry {
  /** Tailscale or public IP */
  address: string;
  /** @deprecated The per-host agent is gone (decision 0033); nothing reads this. Kept so old config files still parse. */
  port: number;
  /** @deprecated The per-host agent is gone (decision 0033); nothing reads this. Kept so old config files still parse. */
  apiKey: string;
  /** SSH configuration */
  ssh: {
    user: string;
    key: string;
    port: number;
  };
}

export interface CliConfig {
  /** Default host for remote operations */
  defaultHost?: string;
  /**
   * Root of the host-first wolves tree: <root>/<host>/<wolf>/.
   *   <root>/local/<wolf>     — wolves running on this machine (authoritative)
   *   <root>/<vpshost>/<wolf> — read-only backup mirror of a VPS wolf's den
   *   <root>/knowledge/base   — legacy KB copy, now a frozen archive (the hub link replaces the Syncthing mirror)
   *   <root>/librarian        — librarian-ops lanes (inbox/kb-feed/receipts/rejected)
   *   <root>/_archive         — retired trees pending migration
   */
  wolvesRoot: string;
  /**
   * The pack librarian (required for the memory/KB system). Records which wolf
   * curates the shared KB and where it runs. host = "local" means it runs on
   * this hub machine (launchd sweep); otherwise it's a registered host name.
   */
  librarian?: { name: string; id?: string; host: string };
  /**
   * Pack model tiers and default transports — the pack layer of model
   * resolution (wolf.yaml `models:` overrides it per wolf). Shape and
   * resolution live in @wolfpack/engine (models.ts).
   */
  models?: PackModels;
  /** Registered hosts */
  hosts: Record<string, HostEntry>;
  /** Who owns this pack. All optional; consumers fall back to generic behaviour. */
  owner?: OwnerConfig;
  /**
   * On-host layout of remote (VPS) hosts. Defaults match the standard layout;
   * the agent honours the same values via WOLFPACK_* env (see agent/src/paths.ts).
   */
  remote?: RemoteLayout;
  /**
   * Override for the shared KB root that wolves read (KB_BASE). Default
   * the hub mirror (~/.wolfpack/workerd/kb-mirror) when it has domains/, else the frozen
   * legacy <wolvesRoot>/knowledge/base. `WOLFPACK_KB_BASE` takes precedence. A plain `KB_BASE` env is honoured
   * ONLY by kbReadBaseDir (read-only consumers), never by kbBaseDir or the wolf .env writers.
   */
  kbBase?: string;
  /** `wolfpack run test` limits (defaults 2 and 2; WOLFPACK_TEST_SLOTS / WOLFPACK_TEST_WORKERS override). */
  tests?: { slots?: number; workersPerRun?: number };
  /** Extra directories searched for helper binaries (tailscale, …) and put on launchd PATH. */
  binDirs?: string[];
  /** `wolfpack run release` settings. */
  release?: {
    /** Default --ref for `release publish` (default "wolf/1uk4"). */
    publishRef?: string;
  };
}

export interface OwnerConfig {
  /** Display name of the owner. */
  name?: string;
  /** IANA timezone, e.g. "Europe/Berlin". */
  tz?: string;
  /** Telegram user id of the owner (default recipient for alerts / pairing). */
  telegramId?: number | string;
}

export interface RemoteLayout {
  /** Parent of per-wolf homes (default "/home"). */
  wolfHomeRoot?: string;
  /** Per-wolf unix user prefix (default "wolf-"). */
  wolfUserPrefix?: string;
  /** Shared KB root on the host (default "/var/wolfpack/kb"). */
  kbRoot?: string;
}

/** Namespace for wolves that run on this machine. */
export const LOCAL_HOST = "local";

const CONFIG_DIR = path.join(os.homedir(), ".wolfpack");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.yaml");

const DEFAULT_CONFIG: CliConfig = {
  wolvesRoot: path.join(os.homedir(), "wolves"),
  hosts: {},
};

export function loadConfig(): CliConfig {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf8");
    const parsed = yamlParse(raw) as Partial<CliConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      wolvesRoot: parsed.wolvesRoot ?? DEFAULT_CONFIG.wolvesRoot,
      hosts: { ...DEFAULT_CONFIG.hosts, ...parsed.hosts },
      owner: parsed.owner,
      remote: parsed.remote,
      binDirs: parsed.binDirs,
      release: parsed.release,
      kbBase: parsed.kbBase,
      tests: parsed.tests,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/** Absolute path to a wolf's directory: <root>/<host>/<wolf>/ */
export function wolfDir(config: CliConfig, host: string, name: string): string {
  return path.join(config.wolvesRoot, host, name);
}

/** Absolute path to a local wolf: <root>/local/<wolf>/ */
export function localWolfDir(config: CliConfig, name: string): string {
  return wolfDir(config, LOCAL_HOST, name);
}

/** Directory holding local wolves: <root>/local/ */
export function localHostDir(config: CliConfig): string {
  return path.join(config.wolvesRoot, LOCAL_HOST);
}

/** The workerd hub KB mirror dir: WORKERD_KB_MIRROR, else <WORKERD_CONFIG_DIR | ~/.wolfpack/workerd>/kb-mirror. */
export function hubKbMirrorDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = (p: string) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
  if (env.WORKERD_KB_MIRROR && path.isAbsolute(home(env.WORKERD_KB_MIRROR))) return home(env.WORKERD_KB_MIRROR);
  return path.join(home(env.WORKERD_CONFIG_DIR || path.join(os.homedir(), ".wolfpack", "workerd")), "kb-mirror");
}

/**
 * KB root for readers and the wolf .env writers (a plain `KB_BASE` env is NOT consulted; see kbReadBaseDir). Order: WOLFPACK_KB_BASE env, config kbBase, then the hub mirror when it
 * has domains/, then the legacy <root>/knowledge/base (frozen archive). Writers use kbWriteBaseDir instead.
 */
export function kbBaseDir(config: CliConfig, env: NodeJS.ProcessEnv = process.env): string {
  return explicitKbBase(config, env) ?? defaultKbBase(config, env);
}

/**
 * READ-ONLY consumers (sandbox snapshot sources). Same as kbBaseDir but a plain `KB_BASE` env is honoured
 * after the explicit settings. Never use this for anything that writes a wolf's .env KB_BASE: a sync run from
 * inside a wolf session would otherwise rewrite every wolf's KB_BASE.
 */
export function kbReadBaseDir(config: CliConfig, env: NodeJS.ProcessEnv = process.env): string {
  return explicitKbBase(config, env) ?? (env.KB_BASE?.trim() || defaultKbBase(config, env));
}

/** Hub mirror when it holds domains/, else the frozen legacy <root>/knowledge/base. */
function defaultKbBase(config: CliConfig, env: NodeJS.ProcessEnv): string {
  const mirror = hubKbMirrorDir(env);
  if (fs.existsSync(path.join(mirror, "domains"))) return mirror;
  return path.join(config.wolvesRoot, "knowledge", "base");
}

/**
 * The KB base the CLI WRITES to (domain scaffolds, domains.yaml, local librarian, setup). Ignores `WOLFPACK_KB_BASE` and
 * config `kbBase` on purpose: those point READERS (a wolf's .env KB_BASE) at a hub mirror, and a writer must never follow them.
 */
export function kbWriteBaseDir(config: CliConfig): string {
  return path.join(config.wolvesRoot, "knowledge", "base");
}

/** The KB base the owner set explicitly (`WOLFPACK_KB_BASE` env, then config `kbBase`), if any. */
export function explicitKbBase(config: CliConfig, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env.WOLFPACK_KB_BASE?.trim() || config.kbBase?.trim();
  return v || undefined;
}

/** Librarian-ops root: <root>/librarian (inbox/kb-feed/receipts/rejected per wolf). */
export function librarianDir(config: CliConfig): string {
  return path.join(config.wolvesRoot, "librarian");
}

export function saveConfig(config: CliConfig): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, yamlStringify(config));
}

/**
 * Write (or, with undefined, remove) the pack's `models:` block, leaving the
 * rest of config.yaml — keys, order and comments — untouched.
 */
export function savePackModels(models: PackModels | undefined, file: string = CONFIG_FILE): void {
  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    // new file
  }
  const doc = parseDocument(raw);
  if (models === undefined) doc.delete("models");
  else doc.set("models", doc.createNode(models));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, doc.toString());
}

export function getHost(config: CliConfig, name?: string): HostEntry | undefined {
  const hostName = name ?? config.defaultHost;
  if (!hostName) return undefined;
  return config.hosts[hostName];
}
