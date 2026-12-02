/**
 * The command table: every wolfpack command is declared here and nowhere else.
 * The parser (parse.ts), `--help` (help.ts) and docs/architecture/cli-commands.md (docs.ts) are generated from it.
 *
 * Handlers are imported lazily so parsing and help never load the command modules.
 */

export type FlagType = "boolean" | "string" | "number" | "list";
export type FlagValue = boolean | string | number | string[];
export type Flags = Record<string, FlagValue>;

export interface FlagSpec {
  name: string; // long name without dashes; also the key in Flags
  type: FlagType;
  short?: string; // one letter, without the dash
  summary?: string;
}

export interface ArgSpec {
  name: string;
  required?: boolean;
  variadic?: boolean;
}

export interface RunContext {
  /** Positional arguments, in declaration order. */
  args: string[];
  flags: Flags;
  /** Passthrough commands only: everything after the group word, unparsed. */
  rest: string[];
}

export interface Command {
  group: string;
  /** Absent for a single-word command (`list`) or a legacy passthrough group. */
  verb?: string;
  summary: string;
  args: ArgSpec[];
  flags: FlagSpec[];
  /** Returns a process exit code to forward, or nothing. */
  run: (ctx: RunContext) => Promise<number | void>;
  /** Legacy: the handler parses its own argv; the rest goes to it unchanged. */
  passthrough?: boolean;
  /** Why a passthrough entry still parses its own argv (shown in docs). */
  legacy?: string;
}

/** Flags every command accepts. Adding a global is one entry here. */
export const GLOBAL_FLAGS: FlagSpec[] = [
  { name: "json", type: "boolean", summary: "Machine-readable output" },
  { name: "yes", type: "boolean", short: "y", summary: "Non-interactive: accept defaults" },
  { name: "help", type: "boolean", short: "h", summary: "Show help" },
];

const s = (v: unknown) => (typeof v === "string" ? v : undefined);
const b = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const n = (v: unknown) => (typeof v === "number" ? v : undefined);
const csv = (v: unknown) => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
const host: FlagSpec = { name: "host", type: "string", summary: "Target host (default from config)" };
const code = (c: number) => (c === 0 ? undefined : c);
const legacyArgv: ArgSpec[] = [];

const configuredPublishRef = async (): Promise<string> => {
  const { loadConfig } = await import("../config.js");
  const { DEFAULT_PUBLISH_REF } = await import("../release-args.js");
  const ref: unknown = loadConfig().release?.publishRef; // yaml can hold any type
  return typeof ref === "string" && ref.trim() ? ref.trim() : DEFAULT_PUBLISH_REF;
};

export const COMMANDS: Command[] = [
  { group: "setup", summary: "First-time setup (hub + librarian + pack models)", args: [], flags: [], run: async ({ flags }) => { await (await import("../commands/setup.js")).setupCmd({ yes: b(flags.yes) }); } },
  {
    group: "add", verb: "wolf", summary: "Create a new wolf (interactive wizard)",
    args: [{ name: "name", required: true }],
    flags: [
      host,
      { name: "role", type: "string" },
      { name: "profile", type: "string", summary: "worker (local) | assistant (24/7 VPS, +telegram)" },
      { name: "domains", type: "string", summary: "Subscribe to these domains, comma separated" },
      { name: "ext", type: "string", summary: "Attach these extensions, comma separated" },
      { name: "telegram-token", type: "string", summary: "Telegram bot token (assistant profile)" },
      { name: "telegram-owner", type: "number", summary: "Telegram owner user id" },
    ],
    run: async ({ args, flags }) => {
      await (await import("../commands/wolf-add.js")).wolfAdd(args[0]!, {
        host: s(flags.host), role: s(flags.role), profile: s(flags.profile), yes: b(flags.yes),
        telegramToken: s(flags["telegram-token"]), telegramOwner: n(flags["telegram-owner"]),
        extensions: csv(flags.ext), domains: csv(flags.domains),
      });
    },
  },
  {
    group: "sync", summary: "Deploy a wolf to its host (bundle); --all syncs every wolf",
    args: [{ name: "wolf" }],
    flags: [
      host,
      { name: "all", type: "boolean", summary: "Sync every wolf on every host" },
      { name: "release", type: "string", summary: "wolfd release tarball (or $WOLFD_RELEASE)" },
      { name: "reset-kb-base", type: "boolean", summary: "Rewrite a local wolf's KB_BASE from config" },
    ],
    run: async ({ args, flags }) => {
      await (await import("../commands/wolf-sync.js")).wolfSync(args[0], {
        host: s(flags.host), all: b(flags.all), resetKbBase: b(flags["reset-kb-base"]), release: s(flags.release),
      });
    },
  },
  { group: "list", summary: "Show all wolves grouped by host", args: [], flags: [], run: async ({ flags }) => { await (await import("../commands/wolf-list.js")).wolfList({ json: b(flags.json) }); } },
  { group: "status", summary: "Wolf health and service state", args: [{ name: "wolf", required: true }], flags: [host], run: async ({ args, flags }) => { await (await import("../commands/wolf-status.js")).wolfStatus(args[0]!, { host: s(flags.host) }); } },
  {
    group: "logs", summary: "View wolf logs", args: [{ name: "wolf", required: true }],
    flags: [host, { name: "follow", type: "boolean", short: "f", summary: "Stream logs in real time" }, { name: "lines", type: "number", summary: "Number of log lines (default 100)" }],
    run: async ({ args, flags }) => { await (await import("../commands/wolf-logs.js")).wolfLogs(args[0]!, { host: s(flags.host), follow: b(flags.follow), lines: n(flags.lines) }); },
  },
  { group: "restart", summary: "Restart a wolf service", args: [{ name: "wolf", required: true }], flags: [host], run: async ({ args, flags }) => { await (await import("../commands/wolf-restart.js")).wolfRestart(args[0]!, { host: s(flags.host) }); } },
  { group: "models", summary: "Resolved model per use (tier, model, thinking, source)", args: [{ name: "wolf" }], flags: [host], run: async ({ args, flags }) => { await (await import("../commands/wolf-models.js")).wolfModels(args[0], { host: s(flags.host), json: b(flags.json) }); } },
  {
    group: "usage", summary: "Model calls, tokens and cost; `usage context|ingest|install-schedule|uninstall-schedule` for the sub-reports",
    args: [{ name: "wolf-or-subcommand" }],
    flags: [
      { name: "since", type: "string", summary: "7d | 30d | 24h | YYYY-MM-DD | all" },
      { name: "by", type: "string", summary: "wolf | model | billing | source | use | day" },
      { name: "no-ingest", type: "boolean", summary: "Read the ledger without ingesting first" },
    ],
    run: async ({ args, flags }) => { await (await import("../commands/usage.js")).usageCmd(args[0], { since: s(flags.since), by: s(flags.by), json: b(flags.json), noIngest: b(flags["no-ingest"]) }); },
  },
  { group: "work", verb: "doctor", summary: "Read-only work-item hygiene check", args: [], flags: [{ name: "domain", type: "string" }], run: async ({ flags }) => { await (await import("../commands/work-doctor.js")).workDoctor({ domain: s(flags.domain), json: b(flags.json) }); } },
  { group: "work", verb: "backfill-feature-stages", summary: "Move features whose tasks all shipped to shipped", args: [], flags: [{ name: "dry-run", type: "boolean" }, { name: "domain", type: "string" }], run: async ({ flags }) => { await (await import("../commands/work-backfill.js")).workBackfillFeatureStages({ dryRun: b(flags["dry-run"]), domain: s(flags.domain) }); } },
  { group: "host", verb: "add", summary: "Interactive VPS setup + agent deploy", args: [{ name: "name", required: true }], flags: [{ name: "ip", type: "string" }, { name: "port", type: "number" }], run: async ({ args, flags }) => { await (await import("../commands/host-add.js")).hostAdd(args[0]!, { ip: s(flags.ip), port: n(flags.port) }); } },
  { group: "host", verb: "list", summary: "Show registered hosts", args: [], flags: [], run: async () => { (await import("../commands/host-list.js")).hostList(); } },
  { group: "host", verb: "status", summary: "Host health + wolf overview", args: [{ name: "name" }], flags: [], run: async ({ args }) => { await (await import("../commands/host-status.js")).hostStatus(args[0]); } },
  { group: "host", verb: "sync", summary: "Check den backup folders (read-only)", args: [{ name: "name" }], flags: [], run: async ({ args }) => { await (await import("../commands/host-sync.js")).hostSync(args[0]); } },
  { group: "host", verb: "redeploy", summary: "Re-provision + redeploy (preserves the API key)", args: [{ name: "name" }], flags: [], run: async ({ args }) => { await (await import("../commands/host-redeploy.js")).hostRedeploy(args[0]); } },
  ...(
    [
      ["list", "Declared domains + subscribers + entry counts", []],
      ["add", "Declare a new domain", [{ name: "name", required: true }]],
      ["show", "Domain metadata + subscribers", [{ name: "name", required: true }]],
      ["rm", "Remove a domain declaration (guarded)", [{ name: "name", required: true }]],
      ["subscribe", "Attach a domain to a wolf", [{ name: "wolf", required: true }, { name: "name", required: true }]],
      ["unsubscribe", "Detach a domain from a wolf", [{ name: "wolf", required: true }, { name: "name", required: true }]],
      ["wolves", "Manage a domain's subscribers (picker)", [{ name: "name", required: true }]],
    ] as [string, string, ArgSpec[]][]
  ).map(([verb, summary, args]): Command => ({
    group: "domain", verb, summary, args,
    flags: verb === "add" ? [{ name: "label", type: "string" }, { name: "description", type: "string" }] : [],
    run: async ({ args: a, flags }) => { await (await import("../commands/domain.js")).domainCmd([verb, ...a], { label: s(flags.label), description: s(flags.description), yes: b(flags.yes) }); },
  })),
  { group: "mesh", summary: "Reconcile den-backup Syncthing folders (--check reports drift only)", args: [], flags: [{ name: "check", type: "boolean" }], run: async ({ flags }) => { await (await import("../commands/mesh.js")).meshCmd({ check: b(flags.check), yes: b(flags.yes) }); } },
  {
    group: "config", summary: "Configure a wolf (domains, extensions, models); no wolf = pack models",
    args: [{ name: "wolf" }], flags: [host, { name: "set", type: "list", summary: "key=value, repeatable (models.fast.model=<id>)" }],
    run: async ({ args, flags }) => { const set = flags.set as string[] | undefined; await (await import("../commands/wolf-config.js")).wolfConfig(args[0], { host: s(flags.host), set: set?.length ? set : undefined }); },
  },

  // Legacy passthrough entries: these handlers still parse their own argv (allow-list parsers or
  // node:util). Later F3 tasks rewrite or delete them. Keep this list minimal.
  { group: "deploy", summary: "Host downloads + verifies a release, switches, health-checks, rolls back", args: legacyArgv, flags: [], passthrough: true, legacy: "raw argv slice in deployCmd wrapper", run: async ({ rest }) => {
      const opt = (k: string) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };
      const vals = new Set(["--release", "--component", "--host", "--health-timeout", "--unit"].map((k) => rest.indexOf(k) + 1).filter((i) => i > 0));
      const ht = opt("--health-timeout");
      const known = new Set(["--release", "--component", "--host", "--health-timeout", "--unit", "--dry-run"]);
      const bad = rest.find((x, i) => x.startsWith("-") && !vals.has(i) && !known.has(x));
      if (bad) { const { UsageError } = await import("./parse.js"); throw new UsageError(`unknown flag ${bad} for deploy`); }
      return code(await (await import("../commands/deploy.js")).deployCmd({
        wolf: rest.find((x, i) => !x.startsWith("-") && !vals.has(i)), component: opt("--component"), release: opt("--release") ?? "",
        host: opt("--host"), dryRun: rest.includes("--dry-run"), unit: opt("--unit"), healthTimeout: ht === undefined ? undefined : Number(ht),
      }));
    } },
  { group: "sandbox", summary: "Copy a host's work ledger, KB lanes and a wolf's den into a dev root", args: legacyArgv, flags: [], passthrough: true, legacy: "node:util parseArgs in sandbox.ts", run: async ({ rest }) => { await (await import("../commands/sandbox.js")).sandboxCmd(rest); } },
  { group: "kb", summary: "Knowledge-base tool on the librarian host (SSH)", args: legacyArgv, flags: [], passthrough: true, legacy: "SSH passthrough to the remote kb tool; flags belong to it (F8 replaces it)", run: async ({ rest }) => { await (await import("../commands/kb.js")).kbCmd(rest); } },
  { group: "release", summary: "Tag + push changed components; `release publish` dispatches the main channel", args: legacyArgv, flags: [], passthrough: true, legacy: "allow-list parser in release-args.ts", run: async ({ rest }) => {
      const { execFileSync } = await import("node:child_process");
      const { runReleaseCli } = await import("../release-args.js");
      await runReleaseCli(rest, {
        dispatch: (ref) => execFileSync("gh", ["workflow", "run", "release-main.yml", "--ref", ref, "-f", `ref=${ref}`], { stdio: "inherit" }),
        release: (await import("../commands/release.js")).releaseCmd,
        defaultRef: await configuredPublishRef(),
        print: (t) => process.stdout.write(t),
      });
    } },
  { group: "pr", summary: "`pr prepare` opens/updates the release PR; `pr post-merge` finishes after the owner merges", args: legacyArgv, flags: [], passthrough: true, legacy: "allow-list parsers parsePrArgs / parsePostMergeArgs", run: async ({ rest }) => {
      const argv = ["pr", ...rest];
      const { postMergeCmd, prCmd } = await import("../commands/pr.js");
      if (rest[0] === "post-merge") return void (await postMergeCmd((await import("../pr-post-merge.js")).parsePostMergeArgs(argv)));
      if (rest[0] !== "prepare") throw new Error("Usage: wolfpack pr prepare [--full] [--dry-run] [--base stable] | wolfpack pr post-merge [--dry-run] [--apply]");
      await prCmd((await import("../pr-prepare.js")).parsePrArgs(argv));
    } },
  { group: "preview", summary: "Run a branch on the Mac stack and return to stable (<ref>|status|off)", args: legacyArgv, flags: [], passthrough: true, legacy: "own argv handling in preview.ts", run: async ({ rest }) => code(await (await import("../commands/preview.js")).previewCmd(rest)) },
  { group: "stack", summary: "Live Mac stack under launchd, and the sandboxed dev stack (`stack dev`)", args: legacyArgv, flags: [], passthrough: true, legacy: "own argv handling in stack.ts", run: async ({ rest }) => code(await (await import("../commands/stack.js")).stackCmd(rest)) },
  { group: "test", summary: "Run vitest with a result cache; agents queue for a slot (run|related)", args: legacyArgv, flags: [], passthrough: true, legacy: "allow-list parser in commands/test.ts", run: async ({ rest }) => code(await (await import("../commands/test.js")).testCmd(["test", ...rest])) },
];
