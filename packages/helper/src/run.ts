import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { HELPER_REQUEST_MAX_BYTES } from "@wolfpack/protocol/helper-socket";
import type { ServiceBackend } from "./backend.js";
import { type Config, loadConfig } from "./config.js";
import { helperFingerprint } from "@wolfpack/client/runtime";
import type { HelperAskBody } from "@wolfpack/protocol/helper-link";
import { createLink, enrol, EnrolError, hubAddress, markHub, readLink, takeEnrolment } from "./link.js";
import { createLog } from "./log.js";
import { closeDropped } from "./outcomes.js";
import { DEFAULT_PATHS, giveToGroup, groupId } from "./platform.js";
import { REFUSAL } from "./refusal.js";
import { createService } from "./service.js";
import { isAnswering, listen, listenPassed } from "./sockets.js";
import { boundTo, initState, type Loaded, loadState, makeSpare, saveState, settle } from "./state.js";
import { MAX_STATEMENT_BYTES, sameList } from "./statement.js";
import { wolvesOf } from "./verify.js";

const WOLF_HELD = 128 * 1024;
const WOLF_UNREAD = 2 * 1024 * 1024;
const ROOT_LINE = 8192;
const OPERATOR_LINE = 2 * MAX_STATEMENT_BYTES + 16 * 1024;
const ASK_ROUND = 5_000;

interface Paths {
  state: string;
  run: string;
  groups: string;
  "config-owner": string;
  config: string;
  "confirm-fd"?: string | undefined;
}

function dropChanged(config: Config, stateDir: string, loaded: Loaded, log: (line: string) => void): Loaded {
  if (!loaded.ok) return loaded;
  const note = createLog(log);
  if (loaded.unreadable) note({ user: undefined, op: "start", outcome: "failed", reason: "a waiting change could not be read and was ignored" });
  const bound = boundTo(config);
  const settled = settle(loaded.state, bound, Date.now());
  const kept = settled.users.filter((u) => {
    const wolves = wolvesOf(config, u.user);
    return wolves !== undefined && sameList(u.wolves, wolves);
  });
  const dropped = settled.users.filter((u) => !kept.includes(u));
  const unbound = loaded.state.boundTo !== bound && loaded.state.waiting.length > 0;
  if (!dropped.length && settled.waiting.length === loaded.state.waiting.length) return { ...loaded, state: { ...settled, users: kept } };
  const state = closeDropped(config, loaded.state, { ...settled, users: kept }, "computer-changed", Date.now());
  try {
    saveState(stateDir, state);
  } catch {
    return { ok: false, reason: "state could not be saved" };
  }
  if (unbound) note({ user: undefined, op: "start", outcome: "ok", reason: "waiting changes dropped: the helper's settings changed since they were accepted" });
  for (const { user } of dropped) note({ user: undefined, op: "start", outcome: "ok", reason: "user cleared", target: user });
  return { ...loaded, state };
}

async function serve(config: Config, paths: Paths, backend: ServiceBackend): Promise<void> {
  const operator = join(paths.run, "operator.sock");
  if (existsSync(operator) && (await isAnswering(operator))) throw new Error("another helper is already running");
  const log = (line: string) => console.log(line);
  try {
    takeEnrolment(paths.state, config.helperId);
  } catch {
    createLog(log)({ user: undefined, op: "hub", outcome: "failed", reason: "the new enrolment could not be taken over" });
  }
  const loaded = dropChanged(config, paths.state, loadState(paths.state, config.helperId), log);
  const spare = !loaded.ok || makeSpare(paths.state, loaded.state);
  if (!spare) createLog(log)({ user: undefined, op: "start", outcome: "failed", reason: REFUSAL.noSpare });
  const noSocket: string[] = [];
  const reload = () => loadConfig(paths.config, Number(paths["config-owner"]));
  const putAsk = async (body: HelperAskBody) => link?.putAsk(body);
  const handle = createService({ config, loaded, stateDir: paths.state, backend, log, spare, noSocket, reload, putAsk });
  const link = loaded.ok ? hubLink(config, paths.state, handle, log) : undefined;
  process.once("SIGTERM", () => {
    link?.stop();
    handle.close();
    process.stdout.write("", () => process.exit(0));
  });
  const fd = paths["confirm-fd"];
  if (fd !== undefined) {
    if (!/^[0-9]+$/.test(fd)) throw new Error("--confirm-fd takes a descriptor number");
    // Only root can open this socket, so whoever is on it is root.
    const asRoot = async (m: unknown) => {
      const reply = await handle({ root: true }, m);
      if ((m as { op?: unknown } | null)?.op !== "list") link?.kick();
      return reply;
    };
    await listenPassed(Number(fd), { maxLine: ROOT_LINE, handle: asRoot });
  }
  await listen(operator, { maxLine: OPERATOR_LINE, handle: (m) => handle({ operator: true }, m) });
  chmodSync(operator, 0o600);
  let missing: unknown;
  for (const { user } of config.wolves) {
    let gid: number;
    try {
      gid = groupId(`wfh-${user}`, paths.groups);
    } catch (error) {
      missing ??= error;
      noSocket.push(user);
      createLog(log)({ user: undefined, op: "start", outcome: "failed", reason: "no socket, group is missing", target: user });
      continue;
    }
    const folder = join(paths.run, user);
    mkdirSync(folder, { recursive: true });
    giveToGroup(folder, gid, 0o750);
    const socket = join(folder, "helper.sock");
    await listen(socket, {
      maxLine: HELPER_REQUEST_MAX_BYTES,
      maxHeldBytes: WOLF_HELD,
      maxUnreadBytes: WOLF_UNREAD,
      handle: (m) => handle({ operator: false, user }, m),
    });
    giveToGroup(socket, gid, 0o660);
  }
  if (noSocket.length && noSocket.length === config.wolves.length) throw missing;
  console.log(loaded.ok ? "helper ready" : `helper refuses everything: ${loaded.reason}`);
  link?.kick();
  void handle.asks.sync();
  setInterval(() => void handle.asks.sync(), ASK_ROUND).unref();
}

function hubLink(config: Config, stateDir: string, service: ReturnType<typeof createService>, log: (line: string) => void) {
  const say = (reason: string) => createLog(log)({ user: undefined, op: "hub", outcome: "failed", reason });
  try {
    const found = readLink(stateDir);
    if (!found) return undefined;
    try {
      hubAddress(found.url);
    } catch {
      say("not linked: the stored hub address must start with https://; enrol again. Keys are still held on this computer");
      return undefined;
    }
    if (found.bound === boundTo(config)) return createLink({ link: found, service, log, mark: (mark, on) => markHub(stateDir, mark, on) });
    say("not linked: the settings changed since the helper was enrolled with the hub; enrol again. Keys are still held on this computer");
  } catch {
    say("not linked: the hub link cannot be trusted or read");
  }
  return undefined;
}

async function enrolFromInput(config: Config, paths: Paths): Promise<void> {
  let text = "";
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 4096) break;
  }
  try {
    const input = z.strictObject({ url: z.string(), fingerprint: z.string(), code: z.string() }).safeParse(JSON.parse(text));
    if (!input.success) throw new EnrolError("the input is not what enrol takes");
    if (await isAnswering(join(paths.run, "operator.sock"))) throw new EnrolError("the helper is running; stop it first");
    console.log(JSON.stringify(await enrol(paths.state, config, input.data)));
  } catch (error) {
    console.log(JSON.stringify({ error: error instanceof EnrolError ? error.message : "failed" }));
    process.exitCode = 1;
  }
}

const COMMANDS = ["init", "serve", "enrol", "fingerprint"];

async function printFingerprint(stateDir: string): Promise<void> {
  const loaded = loadState(stateDir);
  if (!loaded.ok) throw new Error(loaded.reason);
  console.log(await helperFingerprint(loaded.publicKey));
}

export function readArgs(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string", default: DEFAULT_PATHS.config },
      state: { type: "string", default: DEFAULT_PATHS.state },
      run: { type: "string", default: DEFAULT_PATHS.run },
      groups: { type: "string", default: DEFAULT_PATHS.groups },
      "config-owner": { type: "string", default: "0" },
      "confirm-fd": { type: "string" },
    },
  });
  const [command, ...rest] = positionals;
  if (rest.length || !COMMANDS.includes(command ?? "")) throw new Error(`usage: helper ${COMMANDS.join("|")}`);
  return { command: command!, values };
}

export async function run(argv: string[], backend: ServiceBackend): Promise<void> {
  process.umask(0o177);
  try {
    const { command, values } = readArgs(argv);
    const config = loadConfig(values.config, Number(values["config-owner"]));
    if (command === "serve") await serve(config, values, backend);
    else if (command === "enrol") await enrolFromInput(config, values);
    else if (command === "fingerprint") await printFingerprint(values.state);
    else console.log(await initState(values.state, config.helperId));
  } catch (error) {
    console.error(`helper: ${error instanceof Error ? error.message : "failed"}`);
    process.exit(1);
  }
}
