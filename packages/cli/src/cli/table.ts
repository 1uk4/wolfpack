/**
 * The command table: every wolfpack command is declared here and nowhere else.
 * The parser (parse.ts), `--help` (help.ts) and docs/architecture/cli-commands.md (docs.ts) are generated from it.
 *
 * Handlers are imported lazily so parsing and help never load the command modules.
 */

type FlagType = "boolean" | "string" | "number" | "list";
type FlagValue = boolean | string | number | string[];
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

/** The global flags, carried raw. F3-5 resolves profile and token into it; handlers may ignore it. */
export interface Ctx {
  hub?: string;
  token?: string;
  workspace?: string;
  wolf?: string;
  profile?: string;
  json: boolean;
  yes: boolean;
  idempotencyKey?: string;
}

interface RunContext {
  /** Global flags, built once in dispatch. */
  ctx: Ctx;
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
  /** Passthrough only: the verbs it owns. Other verbs of the group fall to declared entries or a usage error. */
  passthroughVerbs?: string[];
}

/** Flags every command accepts. Adding a global is one entry here. */
export const GLOBAL_FLAGS: FlagSpec[] = [
  { name: "hub", type: "string", summary: "Hub URL (default from the profile)" },
  { name: "token", type: "string", summary: "Auth token (default from the token lookup)" },
  { name: "workspace", type: "string", summary: "Workspace to act in (default from the wolf's focus or the profile)" },
  { name: "wolf", type: "string", summary: "Act as this wolf" },
  { name: "profile", type: "string", summary: "CLI profile (local, remote)" },
  { name: "idempotency-key", type: "string", summary: "Make a write safe to retry" },
  { name: "json", type: "boolean", summary: "Machine-readable output" },
  { name: "yes", type: "boolean", short: "y", summary: "Non-interactive: accept defaults" },
  { name: "help", type: "boolean", short: "h", summary: "Show help" },
];

const s = (v: unknown) => (typeof v === "string" ? v : undefined);
const b = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const n = (v: unknown) => (typeof v === "number" ? v : undefined);
const csv = (v: unknown) =>
  typeof v === "string"
    ? v
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : undefined;
/** Machine verbs take the machine as a positional name; `--host` no longer exists. */
const machineArg: ArgSpec = { name: "machine" };
const code = (c: number) => (c === 0 ? undefined : c);
const legacyArgv: ArgSpec[] = [];
const sdk = async () => {
  const m = await import("../commands/sdk-groups.js");
  return { ...m, deps: m.realSdkDeps };
};
const mu = () => import("../commands/machine-update.js");
const realDeps = async (ctx: Ctx) => (await import("../commands/sdk-groups.js")).realSdkDeps(ctx);
const io = (ctx: Ctx, flags: Flags) => ({ json: ctx.json || flags.json === true, yes: ctx.yes || flags.yes === true });

export const COMMANDS: Command[] = [
  {
    group: "doctor",
    summary: "Check this machine can run a local pack (Node, pnpm, git, build, API key, home, ports, network); exit 1 when a required check fails",
    args: [],
    flags: [],
    run: async ({ ctx }) => code(await (await import("../commands/doctor.js")).doctorCmd({ json: ctx.json })),
  },
  {
    group: "pack",
    verb: "init",
    summary: "Write the starter pack models into an empty pack (pack.put)",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.packInit(g.deps(ctx), io(ctx, flags));
    },
  },
  {
    group: "pack",
    verb: "show",
    summary: "Show the pack document and its revision",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.packShow(g.deps(ctx), io(ctx, flags));
    },
  },
  {
    group: "pack",
    verb: "edit",
    summary: "Change pack settings (pack.patch)",
    args: [],
    flags: [{ name: "set", type: "list", summary: "key=value, repeatable; values are JSON (null deletes; quote to force a string)" }],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.packEdit(g.deps(ctx), io(ctx, flags), flags.set as string[] | undefined);
    },
  },
  {
    group: "pack",
    verb: "apply",
    summary: "Replace the pack with the document in a file (pack.put); the hub hands it to the machines",
    args: [],
    flags: [{ name: "file", type: "string", summary: "Pack document, YAML or JSON" }],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.packApply(g.deps(ctx), io(ctx, flags), s(flags.file));
    },
  },
  {
    group: "wolf",
    verb: "add",
    summary: "Create a wolf (API-key transport) on a machine; default: this machine (wolves.create)",
    args: [{ name: "name", required: true }, { name: "machine" }],
    flags: [
      { name: "machine", type: "string", summary: "Machine to run on (default: this machine, from the paired workerd)" },
      { name: "domain", type: "string", summary: "Domain (workspace) the wolf works in" },
      { name: "model", type: "string", summary: "Main model id, e.g. claude-sonnet-5-5" },
    ],
    run: async ({ ctx, flags, args }) => {
      // `--profile` is the global CLI profile; the old wolf-kind values are not accepted there.
      if (ctx.profile === "worker" || ctx.profile === "assistant") {
        const { UsageError } = await import("./parse.js");
        throw new UsageError("--profile is the CLI profile, not the wolf kind");
      }
      const g = await sdk();
      const { readLocalMachine, readJoinedHub } = await import("../commands/local-machine.js");
      const localMachine = await readLocalMachine(undefined, (m) => process.stderr.write(m + "\n"));
      // Only `wolf add` falls back to the paired hub: it is the one command a joined, profile-less machine is told to run.
      await g.wolfAdd(
        g.deps(ctx, await readJoinedHub()),
        io(ctx, flags),
        args[0]!,
        s(flags.machine) ?? args[1] /* positional: deprecated alias of --machine */,
        {
          domain: s(flags.domain),
          model: s(flags.model),
          localMachine,
        },
      );
    },
  },
  {
    group: "wolf",
    verb: "ls",
    summary: "List wolves (wolves.list)",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.wolfLs(g.deps(ctx), io(ctx, flags));
    },
  },
  {
    group: "wolf",
    verb: "status",
    summary: "Wolf state (online, offline, busy)",
    args: [{ name: "wolf", required: true }, machineArg],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.wolfStatus(g.deps(ctx), io(ctx, flags), args[0]!, args[1]);
    },
  },
  {
    group: "wolf",
    verb: "restart",
    summary: "Restart a wolf service (wolves.restart; the hub relays it to the wolf)",
    args: [{ name: "wolf", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.wolfRestart(g.deps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "wolf",
    verb: "prompt",
    summary: "List a wolf's prompts, or replace one from a file with --put <id> --file (wolves.listPrompts, putPrompts; If-Match)",
    args: [{ name: "wolf", required: true }],
    flags: [
      { name: "put", type: "string", summary: "Id of the prompt to replace" },
      { name: "file", type: "string", summary: "Prompt text file (with --put)" },
    ],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.wolfPrompt(g.deps(ctx), io(ctx, flags), args[0]!, { put: s(flags.put), file: s(flags.file) });
    },
  },
  {
    group: "wolf",
    verb: "retire",
    summary: "Retire a wolf; its open items go to the owner unless --reassign-to (wolves.retire)",
    args: [{ name: "wolf", required: true }],
    flags: [{ name: "reassign-to", type: "string", summary: "Hand the open items to this wolf" }],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.wolfRetire(g.deps(ctx), io(ctx, flags), args[0]!, s(flags["reassign-to"]));
    },
  },
  {
    group: "wolf",
    verb: "models",
    summary: "Model per tier for a wolf, from the pack entry (wolves.get)",
    args: [{ name: "wolf", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.wolfModels(g.deps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "wolf",
    verb: "set",
    summary: "Change wolf settings as a merge patch; null deletes a key (wolves.update, If-Match)",
    args: [{ name: "wolf", required: true }],
    flags: [{ name: "set", type: "list", summary: "key=value, repeatable; values are JSON (null deletes; quote to force a string)" }],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.wolfSet(g.deps(ctx), io(ctx, flags), args[0]!, flags.set as string[] | undefined);
    },
  },
  {
    group: "usage",
    summary:
      "Model calls, tokens and cost; `usage context` (session context sizes, not ledger ingest) and `usage hub [wolf]` (hub summaries, usage.stats) are the sub-reports",
    args: [{ name: "wolf-or-subcommand" }, { name: "wolf" }],
    flags: [
      { name: "since", type: "string", summary: "7d | 30d | 24h | YYYY-MM-DD | all" },
      { name: "by", type: "string", summary: "wolf | model | billing | source | use | day | thread" },
      { name: "thread", type: "string", summary: "only rows of this thread id (<wolf>/<kind>-<item>)" },
    ],
    run: async ({ ctx, args, flags }) => {
      if (args[0] === "hub") {
        const { usageHubCmd } = await import("../commands/usage-hub.js");
        await usageHubCmd((await realDeps(ctx)).client, args[1], { since: s(flags.since), by: s(flags.by), json: ctx.json || b(flags.json) });
        return;
      }
      await (await import("../commands/usage.js")).usageCmd(args[0], { since: s(flags.since), by: s(flags.by), thread: s(flags.thread), json: b(flags.json) });
    },
  },
  {
    group: "graph",
    summary:
      "The pack graph: nodes by kind with counts, and edges (GET /v1/graph). --workspace narrows it (--scope is an alias); --watch reprints on graph.changed",
    args: [],
    flags: [
      { name: "scope", type: "string", summary: "Alias of --workspace" },
      { name: "watch", type: "boolean", summary: "Keep running; refetch on graph.changed and resync (Ctrl-C stops)" },
    ],
    run: async ({ ctx, flags }) => {
      const g = await import("../commands/graph-activity.js");
      const ac = new AbortController();
      process.once("SIGINT", () => ac.abort());
      await g.graphCmd(await g.realGraphActivityDeps(ctx), {
        workspace: ctx.workspace ?? s(flags.scope),
        json: ctx.json || b(flags.json),
        watch: b(flags.watch),
        signal: ac.signal,
      });
    },
  },
  {
    group: "activity",
    summary: "Activity history, newest first (GET /v1/activity/history); --follow prints new rows as they are recorded",
    args: [],
    flags: [
      { name: "verb", type: "string", summary: "Only this verb (bound, shipped, ...)" },
      { name: "actor", type: "string", summary: "Only this actor (a wolf name)" },
      { name: "target", type: "string", summary: "A graph id (ent:x, work:x, mach:x) or kind:id" },
      { name: "since", type: "string", summary: "ISO time or age: 1h, 2d" },
      { name: "until", type: "string", summary: "ISO time or age: 1h, 2d" },
      { name: "limit", type: "number", summary: "Rows to print, paged by cursor (default 50)" },
      { name: "follow", type: "boolean", short: "f", summary: "Keep running; print rows on activity.recorded (Ctrl-C stops)" },
    ],
    run: async ({ ctx, flags }) => {
      const g = await import("../commands/graph-activity.js");
      const ac = new AbortController();
      process.once("SIGINT", () => ac.abort());
      await g.activityCmd(await g.realGraphActivityDeps(ctx), {
        verb: s(flags.verb),
        actor: s(flags.actor),
        target: s(flags.target),
        workspace: ctx.workspace,
        since: s(flags.since),
        until: s(flags.until),
        limit: n(flags.limit),
        json: ctx.json || b(flags.json),
        follow: b(flags.follow),
        signal: ac.signal,
      });
    },
  },
  {
    group: "machine",
    verb: "add",
    summary:
      "Add a machine to the pack and print the one-line install with a machine:<name> pairing code (pack.patch with If-Match, identity.mintPairingCode; the hub serves GET /v1/install)",
    args: [{ name: "name", required: true }],
    flags: [
      { name: "roles", type: "string", summary: "Comma list (default worker)" },
      { name: "channel", type: "string", summary: "stable (default) or main" },
      {
        name: "hub-url",
        type: "string",
        summary:
          "https (or private-network http) hub URL the new machine uses; required when this CLI's hub is loopback or a socket (default WOLFPACK_PUBLIC_HUB_URL, else this CLI's hub)",
      },
    ],
    run: async ({ ctx, flags, args }) => {
      const g = await mu();
      await g.machineAdd(await realDeps(ctx), io(ctx, flags), args[0]!, { roles: csv(flags.roles), channel: s(flags.channel), hubUrl: s(flags["hub-url"]) });
    },
  },
  {
    group: "join",
    summary:
      "Join this machine to an existing hub as a worker: pair with the code, install a user service (systemd --user or launchd) with a key file, start it",
    args: [{ name: "hub", required: true }],
    flags: [
      { name: "code", type: "string", summary: "Pairing code from `machine add` (not needed when already paired with this hub)" },
      { name: "wolves-dir", type: "string", summary: "Wolves directory (default ~/wolves/local)" },
      { name: "port", type: "number", summary: "Local workerd port (default 7142)" },
      { name: "workerd", type: "string", summary: "Path to workerd.mjs (default: beside this CLI in the install bundle)" },
      { name: "no-start", type: "boolean", summary: "Write the service file but do not start it" },
    ],
    run: async ({ flags, args }) => {
      const m = await import("../commands/join.js");
      await m.join(
        {
          hub: args[0]!,
          code: s(flags.code),
          wolvesDir: s(flags["wolves-dir"]),
          port: typeof flags.port === "number" ? flags.port : undefined,
          workerd: s(flags.workerd),
          noStart: flags["no-start"] === true,
        },
        m.realJoinDeps(),
      );
    },
  },
  {
    group: "machine",
    verb: "ls",
    summary: "List machines (machines.list)",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.machineLs(g.deps(ctx), io(ctx, flags));
    },
  },
  {
    group: "presence",
    summary: "Who is up: machines (link, last seen), wolves (state, focus) and consoles (presence.get)",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.presenceShow(g.deps(ctx), io(ctx, flags));
    },
  },
  {
    group: "machine",
    verb: "key-ack",
    summary: "Acknowledge a machine's key (machines.ackKey)",
    args: [
      { name: "machine", required: true },
      { name: "fingerprint", required: true },
    ],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.machineKeyAck(g.deps(ctx), io(ctx, flags), args[0]!, args[1]!);
    },
  },
  {
    group: "machine",
    verb: "logs",
    summary: "Tail a service or wolf log on a machine (machine command logs.fetch)",
    args: [
      { name: "machine", required: true },
      { name: "target", required: true },
    ],
    flags: [
      { name: "follow", type: "boolean", short: "f", summary: "Keep streaming" },
      { name: "lines", type: "number", summary: "Tail size (default 200)" },
    ],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      const ac = new AbortController();
      process.once("SIGINT", () => ac.abort());
      await g.machineLogs(g.deps(ctx), io(ctx, flags), args[0]!, args[1], { follow: b(flags.follow), lines: n(flags.lines), signal: ac.signal });
    },
  },
  {
    group: "machine",
    verb: "status",
    summary: "Machine health + wolf overview",
    args: [{ name: "machine", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await mu();
      await g.machineStatus(await realDeps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "machine",
    verb: "rotate",
    summary: "Rotate a machine's keys (machines.command rotate); confirm with machine key-ack",
    args: [{ name: "machine", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await mu();
      await g.machineRotate(await realDeps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "machine",
    verb: "ro-setup",
    summary:
      "Create the read-only wolfpack-ro ssh account on a host over admin ssh, with its own key and an ssh alias <name>-ro. One ro key per host: re-running from another machine replaces it. For a non-default port use your ssh config",
    args: [{ name: "ssh-target", required: true }],
    flags: [
      { name: "name", type: "string", summary: "Alias for the host (required); the ssh alias is <name>-ro" },
      { name: "dry-run", type: "boolean", summary: "Print the script and config changes without connecting" },
      { name: "key", type: "string", summary: "Admin ssh key file" },
    ],
    run: async ({ flags, args }) => {
      const g = await import("../commands/machine-ro.js");
      process.stdout.write(`${await g.machineRoSetup(args[0]!, { name: s(flags.name), dryRun: b(flags["dry-run"]), adminKey: s(flags.key) })}\n`);
    },
  },
  {
    group: "update",
    verb: "apply",
    summary: "Tell a machine to download, verify and switch to a release (machines.command update.apply)",
    args: [{ name: "machine", required: true }],
    flags: [{ name: "version", type: "string", summary: "Not supported yet (pinned versions); update apply installs the channel latest" }],
    run: async ({ ctx, flags, args }) => {
      const g = await mu();
      await g.updateApply(await realDeps(ctx), io(ctx, flags), args[0]!, s(flags.version));
    },
  },
  {
    group: "update",
    verb: "rollback",
    summary: "Roll a machine back to its previous release (machines.command update.rollback)",
    args: [{ name: "machine", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await mu();
      await g.updateRollback(await realDeps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "update",
    verb: "status",
    summary: "Channel and component versions (updates.get)",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await mu();
      await g.updateStatus(await realDeps(ctx), io(ctx, flags));
    },
  },
  {
    group: "login",
    summary: "Pair this CLI with a hub and save a profile (default name: remote); the token goes to the keychain or a 0600 file",
    args: [{ name: "hub", required: true }],
    flags: [
      { name: "code", type: "string", summary: "Pairing code (prompted if absent)" },
      { name: "name", type: "string", summary: "Profile name (default remote)" },
      { name: "label", type: "string", summary: "Device label (default the host name)" },
    ],
    run: async ({ ctx, args, flags }) => {
      const a = await import("../commands/auth.js");
      await a.loginCmd(await a.realAuthDeps(), { hub: args[0]!, code: s(flags.code), name: s(flags.name), label: s(flags.label) }, ctx.json);
    },
  },
  {
    group: "run",
    summary: "Run a workspace command from .wolfpack/commands.yaml (put the command's own flags after --); approved once per device",
    args: [{ name: "name" }, { name: "args", variadic: true }],
    flags: [{ name: "list", type: "boolean", summary: "List the entries; needs no approval" }],
    run: async ({ ctx, args, flags }) => {
      const r = await import("../commands/run.js");
      return code(await r.runCmd(await r.realRunDeps(), { name: args[0], list: b(flags.list), args: args.slice(1), json: ctx.json, yes: ctx.yes }));
    },
  },
  {
    group: "up",
    summary: "Run a local pack of one in the foreground: scaffold a wolf, start wolfd and the console, print the URL (needs an Anthropic API key)",
    args: [],
    flags: [
      { name: "wolf", type: "string", summary: "Wolf name (default scout)" },
      { name: "wolfd-port", type: "number", summary: "wolfd port (default 3141)" },
      { name: "console-port", type: "number", summary: "Console port (default 3300)" },
    ],
    run: async ({ flags }) => code(await (await import("../commands/up.js")).upCmd(flags)),
  },
  {
    group: "whoami",
    summary: "Show the resolved profile, hub and token source (never the token)",
    args: [],
    flags: [],
    run: async ({ ctx }) => {
      const a = await import("../commands/auth.js");
      await a.whoamiCmd(await a.realAuthDeps(), ctx, ctx.json);
    },
  },
  {
    group: "profile",
    verb: "ls",
    summary: "List profiles (* marks the default)",
    args: [],
    flags: [],
    run: async ({ ctx }) => {
      const a = await import("../commands/auth.js");
      a.profileLs(await a.realAuthDeps(), ctx.json);
    },
  },
  {
    group: "profile",
    verb: "use",
    summary: "Set the default profile",
    args: [{ name: "name", required: true }],
    flags: [],
    run: async ({ ctx, args }) => {
      const a = await import("../commands/auth.js");
      a.profileUse(await a.realAuthDeps(), args[0]!, ctx.json);
    },
  },
  {
    group: "profile",
    verb: "rm",
    summary: "Remove a profile and its stored token",
    args: [{ name: "name", required: true }],
    flags: [],
    run: async ({ ctx, args }) => {
      const a = await import("../commands/auth.js");
      a.profileRm(await a.realAuthDeps(), args[0]!, ctx.json);
    },
  },
  {
    group: "workspace",
    verb: "ls",
    summary: "List workspaces (workspaces.list)",
    args: [],
    flags: [],
    run: async ({ ctx, flags }) => {
      const g = await sdk();
      await g.workspaceLs(g.deps(ctx), io(ctx, flags));
    },
  },
  {
    group: "workspace",
    verb: "add",
    summary: "Create a workspace (workspaces.create)",
    args: [{ name: "name", required: true }],
    flags: [{ name: "label", type: "string", summary: "display label" }],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.workspaceAdd(g.deps(ctx), io(ctx, flags), args[0]!, flags.label as string | undefined);
    },
  },
  {
    group: "workspace",
    verb: "rm",
    summary: "Delete a workspace; its KB folder stays (workspaces.delete)",
    args: [{ name: "name", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.workspaceRm(g.deps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "workspace",
    verb: "show",
    summary: "Workspace metadata (workspaces.get)",
    args: [{ name: "name", required: true }],
    flags: [],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.workspaceShow(g.deps(ctx), io(ctx, flags), args[0]!);
    },
  },
  {
    group: "workspace",
    verb: "set",
    summary: "Change workspace settings (workspaces.update)",
    args: [{ name: "name", required: true }],
    flags: [{ name: "set", type: "list", summary: "key=value, repeatable" }],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.workspaceSet(g.deps(ctx), io(ctx, flags), args[0]!, flags.set as string[] | undefined);
    },
  },
  {
    group: "workspace",
    verb: "push",
    summary: "Push workspace.yaml to the hub; a stale base is refused (workspaces.putShape)",
    args: [{ name: "name", required: false }],
    flags: [{ name: "file", type: "string", summary: "path to workspace.yaml (default: the one at or above the current directory)" }],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.workspacePush(g.deps(ctx), io(ctx, flags), args[0], flags.file as string | undefined);
    },
  },
  {
    group: "workspace",
    verb: "instructions",
    summary: "Sync hub instructions and standards: pull|push|seed <name> (workspaces.instructions*)",
    args: [
      { name: "action", required: true },
      { name: "name", required: true },
    ],
    flags: [
      { name: "dir", type: "string", summary: "local directory (default .wolfpack/instructions/<name>)" },
      { name: "from", type: "string", summary: "seed: repo root holding AGENTS.md and packages/agents/standards" },
      { name: "delete", type: "string", summary: "push: delete this doc (uses the recorded revision)" },
      { name: "force", type: "boolean", summary: "pull: overwrite local edits" },
    ],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      const d = g.deps(ctx);
      const i = io(ctx, flags);
      const { instructionsPull, instructionsPush, instructionsSeed } = await import("../commands/workspace-instructions.js");
      const a = args[0],
        n = args[1]!;
      if (a === "pull") await instructionsPull(d, i, n, flags.dir as string | undefined, flags.force === true);
      else if (a === "push") await instructionsPush(d, i, n, flags.dir as string | undefined, flags.delete as string | undefined);
      else if (a === "seed") await instructionsSeed(d, i, n, flags.from as string | undefined);
      else throw new (await import("./parse.js")).UsageError("workspace instructions needs pull, push or seed");
    },
  },
  {
    group: "workspace",
    verb: "prune",
    summary: "List finished sub-agent worktrees that are clean and merged; --apply removes them and their branches (asks first, never forces)",
    args: [],
    flags: [
      { name: "apply", type: "boolean", summary: "Remove them" },
      { name: "yes", type: "boolean", summary: "Do not ask before removing" },
      { name: "root", type: "string", summary: "workspaces root (default <wolf home>/workspaces)" },
    ],
    run: async ({ ctx, flags }) => {
      const { pruneCmd } = await import("../commands/workspace-prune.js");
      const { readRunning } = await import("../commands/workspace-tidy.js");
      const { loadConfig, localWolfDir } = await import("../core/config.js");
      const wolf = ctx.wolf ?? process.env.WOLFPACK_WOLF;
      if (!wolf) throw new (await import("./parse.js")).UsageError("workspace prune needs --wolf <name> (or WOLFPACK_WOLF)");
      const path = await import("node:path");
      const { prompt } = await import("../core/prompts.js");
      const wolfHome = localWolfDir(loadConfig(), wolf);
      await pruneCmd({
        root: (flags.root as string | undefined) ?? path.join(wolfHome, "workspaces"),
        apply: flags.apply === true,
        yes: flags.yes === true,
        running: readRunning(path.join(wolfHome, "den"), true),
        confirm: async (q) => process.stdin.isTTY === true && /^y(es)?$/i.test(await prompt(`${q}(y/N)`)),
        out: (s) => console.log(s),
      });
    },
  },
  {
    group: "workspace",
    verb: "tidy",
    summary: "Move worktrees next to the workspace folder of their repo; dry run unless --apply",
    args: [],
    flags: [
      { name: "apply", type: "boolean", summary: "Do the moves (asks first)" },
      { name: "root", type: "string", summary: "workspaces root (default <wolf home>/workspaces)" },
      { name: "assume-idle", type: "boolean", summary: "Treat no thread as running (wolfd state is not read)" },
    ],
    run: async ({ ctx, flags }) => {
      const { tidyCmd, readRunning } = await import("../commands/workspace-tidy.js");
      const { loadConfig, localWolfDir } = await import("../core/config.js");
      const { prompt } = await import("../core/prompts.js");
      const wolf = ctx.wolf ?? process.env.WOLFPACK_WOLF;
      if (!wolf) throw new (await import("./parse.js")).UsageError("workspace tidy needs --wolf <name> (or WOLFPACK_WOLF)");
      const path = await import("node:path");
      const wolfHome = localWolfDir(loadConfig(), wolf);
      await tidyCmd({
        root: (flags.root as string | undefined) ?? path.join(wolfHome, "workspaces"),
        wolf,
        apply: flags.apply === true,
        running: flags["assume-idle"] === true ? [] : readRunning(path.join(wolfHome, "den")),
        confirm: async (q) => /^y(es)?$/i.test(await prompt(`${q}(y/N)`)),
        out: (s) => console.log(s),
      });
    },
  },
  {
    group: "workspace",
    verb: "doctor",
    summary: "Check workspace.yaml against the hub: invalid, stale or differing (workspaces.get)",
    args: [{ name: "name", required: true }],
    flags: [{ name: "file", type: "string", summary: "path to workspace.yaml (default: the one at or above the current directory)" }],
    run: async ({ ctx, flags, args }) => {
      const g = await sdk();
      await g.workspaceDoctor(g.deps(ctx), io(ctx, flags), args[0]!, flags.file as string | undefined);
    },
  },
  // hub + device (F3-10, decision 0003): `hub` folds in the old hubd binary.
  {
    group: "hub",
    verb: "serve",
    summary: "Run the hub in this process (--snapshot <host> serves a read-only copy of a host)",
    args: [],
    flags: [
      { name: "data-dir", type: "string", summary: "Hub data dir (default $WOLFPACK_HUB_DATA_DIR or ~/.wolfpack/hub)" },
      { name: "port", type: "number", summary: "Default 3142" },
      { name: "host", type: "string" },
      { name: "socket", type: "string" },
      { name: "socket-mode", type: "string" },
      { name: "console-url", type: "string" },
      { name: "seed-domains", type: "string" },
      { name: "seed-wolf", type: "list" },
      { name: "snapshot", type: "string", summary: "Pull a read-only copy of <host> and serve it (dev mode)" },
      { name: "allow-network", type: "boolean" },
    ],
    run: async ({ ctx, flags }) => {
      await (await import("../commands/hub.js")).hubServe(ctx, flags);
    },
  },
  {
    group: "hub",
    verb: "service",
    summary: "Hub as a per-user service: install|start|stop|status|logs|uninstall (launchd on macOS, systemd on Linux)",
    args: [{ name: "action", required: true }],
    flags: [
      { name: "data-dir", type: "string" },
      { name: "port", type: "number" },
      { name: "follow", type: "boolean", short: "f" },
      { name: "lines", type: "number", short: "n" },
    ],
    run: async ({ ctx, args, flags }) => code((await (await import("../commands/hub.js")).hubService(ctx, args[0]!, flags)) ?? 0),
  },
  {
    group: "hub",
    verb: "export",
    summary: "Local, hub stopped: write the hub state to a tar",
    args: [],
    flags: [
      { name: "data-dir", type: "string" },
      { name: "out", type: "string" },
    ],
    run: async ({ ctx, flags }) => {
      await (await import("../commands/hub.js")).hubExport(ctx, flags);
    },
  },
  {
    group: "hub",
    verb: "import",
    summary: "Local: restore a tar into a missing or empty data dir (needs --yes)",
    args: [],
    flags: [
      { name: "data-dir", type: "string" },
      { name: "in", type: "string" },
    ],
    run: async ({ ctx, flags }) => {
      await (await import("../commands/hub.js")).hubImport(ctx, flags);
    },
  },
  {
    group: "hub",
    verb: "work-orphans",
    summary: "Local, hub stopped: list (default) or delete (--apply --yes) lone work.created items with no file",
    args: [],
    flags: [
      { name: "data-dir", type: "string" },
      { name: "apply", type: "boolean" },
      { name: "force", type: "boolean" },
    ],
    run: async ({ ctx, flags }) => {
      await (await import("../commands/hub.js")).hubWorkOrphans(ctx, flags);
    },
  },
  {
    group: "hub",
    verb: "kb-retire",
    summary: "Retire KB entries through the running hub (owner only)",
    args: [],
    flags: [
      { name: "id", type: "list", summary: "Entry id, repeatable" },
      { name: "dry-run", type: "boolean" },
      { name: "force", type: "boolean" },
    ],
    run: async ({ ctx, flags }) => {
      await (await import("../commands/hub.js")).hubKbRetire(ctx, flags);
    },
  },
  {
    group: "hub",
    verb: "rebuild",
    summary: "KB section rebuild through the running hub: preview <domain> | apply <planId> | restore <domain> <stamp> | ls",
    args: [{ name: "sub", required: true }, { name: "a" }, { name: "b" }],
    flags: [
      { name: "wait", type: "boolean" },
      { name: "from-scratch", type: "boolean" },
      { name: "allow-collapse", type: "boolean" },
      { name: "allow-kmeans-fallback", type: "boolean" },
      { name: "apply-cross-moves", type: "boolean" },
      { name: "approve-move", type: "list" },
    ],
    run: async ({ ctx, args, flags }) => {
      await (await import("../commands/hub.js")).hubRebuild(ctx, args, flags);
    },
  },
  {
    group: "device",
    verb: "pair",
    summary: "Local: print a single-use pairing code (valid 10 minutes) for a device",
    args: [],
    flags: [
      { name: "data-dir", type: "string" },
      { name: "kind", type: "string", summary: "worker | console | browser (default browser)" },
      { name: "host-id", type: "string" },
      { name: "url", type: "string" },
      { name: "label", type: "string" },
      { name: "signed", type: "boolean" },
      { name: "owner", type: "boolean" },
    ],
    run: async ({ ctx, flags }) => {
      await (await import("../commands/hub.js")).devicePair(ctx, flags);
    },
  },
  {
    group: "device",
    verb: "ls",
    summary: "List paired devices (never the secrets)",
    args: [],
    flags: [],
    run: async ({ ctx }) => {
      await (await import("../commands/hub.js")).deviceLs(ctx);
    },
  },
  {
    group: "device",
    verb: "revoke",
    summary: "Revoke a device (needs --yes)",
    args: [{ name: "id", required: true }],
    flags: [],
    run: async ({ ctx, args }) => {
      await (await import("../commands/hub.js")).deviceRevoke(ctx, args[0]!);
    },
  },
  {
    group: "device",
    verb: "owner",
    summary: "Local, host only: mark a device (or the token in --token-file) as the hub owner",
    args: [{ name: "id" }],
    flags: [
      { name: "data-dir", type: "string" },
      { name: "unset", type: "boolean" },
      { name: "token-file", type: "string" },
    ],
    run: async ({ ctx, args, flags }) => {
      await (await import("../commands/hub.js")).deviceOwner(ctx, args, flags);
    },
  },
  // Hub kb and memory verbs (07 §3). Contract until F8/F9 land: not_ready (exit 6), no SDK call.
  // `kb rebuild` stays with the legacy passthrough below until F8 replaces it.
  ...(
    [
      ["kb", "search", "Search the knowledge base", [{ name: "query", required: true }]],
      ["kb", "show", "Show one KB entry", [{ name: "id", required: true }]],
      ["kb", "graph", "KB graph", []],
      ["kb", "commit", "Commit pending KB changes", []],
      ["kb", "activity", "Recent KB activity", []],
      ["memory", "status", "Memory pipeline status", []],
      ["memory", "tree", "Memory tree", []],
      ["memory", "topic", "Show a memory topic", [{ name: "name", required: true }]],
      ["memory", "observations", "List observations", []],
      ["memory", "consolidate", "Run consolidation", []],
      ["memory", "promote", "Promote topics to the KB", []],
      ["memory", "contribute", "Contribute a note to memory", [{ name: "text", required: true }]],
    ] as [string, string, string, ArgSpec[]][]
  ).map(([group, verb, summary, args]): Command => ({
    group,
    verb,
    summary,
    args,
    flags: [],
    run: async () => {
      const { CliError } = await import("./errors.js");
      throw new CliError("not_ready", `${group} ${verb} needs the hub ${group === "kb" ? "kb routes (F8)" : "memory routes (F9)"}`);
    },
  })),

  // Build tooling left the product binary (07 §5): the old names only print a hint, then exit 2.
  ...["test", "pr", "release", "preview", "stack", "sandbox"].map((group): Command => ({
    group,
    summary: `Moved: use "wolfpack run ${group}"`,
    args: legacyArgv,
    flags: [],
    passthrough: true,
    legacy: "hint only; the tool is in packages/devtools",
    run: async () => {
      const { UsageError } = await import("./parse.js");
      throw new UsageError(`"wolfpack ${group}" moved; use "wolfpack run ${group}" (flags go after --)`);
    },
  })),

  {
    group: "runtime",
    verb: "migrate",
    summary: "Move this Mac's stack from the source checkout onto the one bundle update path (plist backups kept; --revert undoes it)",
    args: [],
    flags: [
      { name: "dry-run", type: "boolean", summary: "Print the plan and change nothing" },
      { name: "revert", type: "boolean", summary: "Restore the .bak plists and set runtime: source" },
    ],
    run: async ({ flags }) => {
      const g = await import("../commands/runtime-migrate.js");
      const c = await g.runtimeMigrate({ dryRun: b(flags["dry-run"]) === true, revert: b(flags.revert) === true }, (m) => process.stdout.write(`${m}\n`));
      return code(c);
    },
  },

  // Legacy passthrough entries: these handlers still parse their own argv (allow-list parsers or
  // node:util). Later F3 tasks rewrite or delete them. Keep this list minimal.
  {
    group: "kb",
    summary: "Legacy SSH kb tool: status|reorg|rebuild|sweep|flatten (the hub `kb rebuild` replaces it in F8)",
    args: legacyArgv,
    flags: [],
    passthrough: true,
    passthroughVerbs: ["status", "reorg", "rebuild", "sweep", "flatten"],
    legacy: "SSH passthrough to the remote kb tool; flags belong to it (F8 replaces it)",
    run: async ({ rest }) => (await import("../commands/kb.js")).kbCmd(rest),
  },
];
