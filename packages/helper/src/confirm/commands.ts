import type net from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { adminWarnings } from "../admin-warning.js";
import { printable } from "../escape.js";
import { unsafePart } from "../install/source.js";
import { type List, ListSchema } from "../list-reply.js";
import { Refusal as CheckFailed, type Sys } from "../install/sys.js";
import { REFUSAL } from "../refusal.js";
import { addressLines, MARKED, quoted, screenOf, summary, unreadable, waitingChanges, wrap } from "./screen.js";

const USAGE =
  "usage: /usr/local/lib/wolfpack-helper/confirm list | approve <change id> | reject <change id> | disconnect <user> <service> | replaced <user> <service>";
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LAPSE_MS = 10 * 60_000;
const MIN_COLUMNS = 20;

const NOTHING = "Nothing was changed.";
const CANCELLED = `Cancelled. ${NOTHING}`;
const CHANGED = "Something changed while this was on screen. Nothing was applied. Start again.";
const question = (user: string) =>
  `Was this key ever in the files of the wolf of user ${quoted(user)}? Type yes, no or unknown (unknown counts as yes) and press Enter. Anything else cancels. This screen lapses in 10 minutes.`;
const IN_WOLF_FILES: Record<string, boolean> = { yes: true, unknown: true, no: false };
const LAPSED = "This screen lapsed. Nothing was applied. Start again.";
const NO_SUCH = "No waiting change has that ID.";
const UNKNOWN = "It is not known whether this took effect. Run list to see.";
const REVOKE = "It may not have happened. Revoke the key at the service.";

const SAID: Partial<Record<(typeof REFUSAL)[keyof typeof REFUSAL], string>> = {
  [REFUSAL.internal]: UNKNOWN,
  [REFUSAL.stateChanged]: CHANGED,
  [REFUSAL.otherStatement]: CHANGED,
  [REFUSAL.noSuchChange]: NO_SUCH,
  [REFUSAL.settingsChanged]: "The helper's settings changed or cannot be read. Restart the helper. Nothing was applied.",
  [REFUSAL.noSpare]: "The helper has no room to save safely; the disk may be full. Nothing was applied.",
  [REFUSAL.expired]: "This change has expired. Nothing was applied. Send it again from the console.",
  [REFUSAL.notConnected]: `That service is not connected. ${NOTHING}`,
  [REFUSAL.tooManyMarked]: "The helper cannot remember another marked key. Nothing was applied.",
  [REFUSAL.unsaved]: `The helper could not save, and refuses everything until it is restarted. ${UNKNOWN}`,
};

export const isTerminal = (...streams: { isTTY?: boolean }[]): boolean => streams.every((stream) => stream.isTTY === true);

export function askOn(input: Readable, output: Writable, question: string, ms: number): Promise<string | undefined> {
  const reader = createInterface({ input, output });
  return new Promise((resolve) => {
    const done = (line?: string) => {
      clearTimeout(timer);
      resolve(line);
      reader.close();
    };
    const timer = setTimeout(done, ms);
    reader.once("close", () => done());
    reader.question(`${question}\n> `, done);
  });
}

export interface Deps {
  sys: Pick<Sys, "uid" | "stat" | "run">;
  script: string;
  node: string;
  socket: string;
  terminal: boolean;
  columns: number | undefined;
  say(line: string): void;
  ask(question: string, ms: number): Promise<string | undefined>;
  now(): number;
  randomInt(max: number): number;
  connect(path: string): net.Socket;
  connectMs: number;
  replyMs: number;
}

type Answer = { ok: true; marked: boolean } | { ok: false; error: string };
/** `sent`: the helper may have acted on it. */
type Exchange = { reply: unknown } | { sent: boolean };

function exchange(deps: Deps, message: object): Promise<Exchange> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let sent = false;
    const socket = deps.connect(deps.socket);
    const done = (result: Exchange) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const lost = () => done({ sent });
    let timer = setTimeout(lost, deps.connectMs);
    socket.on("error", lost);
    socket.on("close", lost);
    socket.on("connect", () => {
      clearTimeout(timer);
      timer = setTimeout(lost, deps.replyMs);
      sent = true;
      socket.write(`${JSON.stringify(message)}\n`);
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      try {
        done({ reply: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      } catch {
        lost();
      }
    });
  });
}

const answerOf = (reply: unknown): Answer | undefined => {
  const { ok, error, marked } = (reply ?? {}) as { ok?: unknown; error?: unknown; marked?: unknown };
  if (ok === true) return { ok, marked: marked === true };
  return ok === false && typeof error === "string" ? { ok, error } : undefined;
};

const refusedText = (error: string) =>
  Object.hasOwn(SAID, error) ? (SAID as Record<string, string>)[error]! : `The helper refused: "${printable(error)}". Nothing was applied.`;

async function fetchList(deps: Deps): Promise<List | undefined> {
  const got = await exchange(deps, { op: "list" });
  if (!("reply" in got)) return void deps.say(`The helper ${got.sent ? "did not answer" : "could not be reached"}. ${NOTHING}`);
  const answer = answerOf(got.reply);
  if (answer && !answer.ok) return void deps.say(answer.error === REFUSAL.internal ? "The list could not be read." : refusedText(answer.error));
  const list = ListSchema.safeParse(got.reply);
  if (!list.success) return void deps.say(`The helper's answer could not be read. ${NOTHING}`);
  return list.data;
}

async function send(deps: Deps, message: object, done: string): Promise<{ status: number; error?: string; marked?: boolean }> {
  const got = await exchange(deps, message);
  const answer = "reply" in got ? answerOf(got.reply) : undefined;
  if (answer?.ok) return (deps.say(done), { status: 0, marked: answer.marked });
  if (answer) return (deps.say(refusedText(answer.error)), { status: 1, error: answer.error });
  deps.say("sent" in got && !got.sent ? `The helper could not be reached. ${NOTHING}` : UNKNOWN);
  return { status: 1 };
}

/** The line the administrator typed, or undefined once the screen lapsed or the input ended. */
async function typed(deps: Deps, question: string): Promise<string | undefined> {
  const shown = deps.now();
  const line = await deps.ask(question, LAPSE_MS);
  if (deps.now() - shown >= LAPSE_MS) return void deps.say(LAPSED);
  if (line === undefined) return void deps.say(CANCELLED);
  return line.trim();
}

async function agreed(deps: Deps): Promise<boolean> {
  const line = await typed(deps, "Type yes and press Enter. Anything else cancels.");
  if (line !== undefined && line !== "yes") deps.say(CANCELLED);
  return line === "yes";
}

async function showList(deps: Deps): Promise<number> {
  const list = await fetchList(deps);
  if (!list) return 1;
  const changes = waitingChanges(list);
  if (!changes.length) deps.say("No changes are waiting.");
  for (const { id, statement, listed } of changes) {
    deps.say(statement ? summary(statement) : unreadable(id));
    if (listed.marked) deps.say(`  ${MARKED}`);
  }
  for (const { user, service, address } of list.marked ?? []) {
    deps.say(`user ${quoted(user)}  service ${quoted(service)}  ${MARKED}`);
    for (const line of addressLines(address)) deps.say(`  ${line}`);
  }
  return 0;
}

async function approve(deps: Deps, changeId: string): Promise<number> {
  if (deps.columns && deps.columns < MIN_COLUMNS)
    return (deps.say(`This terminal is too narrow to show the change. Make it at least ${MIN_COLUMNS} columns wide. ${NOTHING}`), 1);
  const list = await fetchList(deps);
  if (!list) return 1;
  const found = waitingChanges(list).find((c) => c.id === changeId);
  if (!found) return (deps.say(NO_SUCH), 1);
  if (!found.statement) return (deps.say(unreadable(found.id)), 1);
  const screen = screenOf(list, found.listed, found.statement, adminWarnings(deps.sys, list.users));
  if (!screen) return (deps.say(`This program cannot show that kind of change. ${NOTHING}`), 1);
  for (const line of screen.lines) deps.say(line);
  let answer: { inWolfFiles?: boolean } = {};
  if (found.statement.change.kind === "key" && !found.listed.marked) {
    const said = await typed(deps, question(found.statement.user));
    if (said === undefined) return 1;
    if (!Object.hasOwn(IN_WOLF_FILES, said)) return (deps.say(CANCELLED), 1);
    answer = { inWolfFiles: IN_WOLF_FILES[said]! };
    if (answer.inWolfFiles) deps.say(`It will read "${MARKED}".`);
  }
  const code = Array.from({ length: 6 }, () => ALPHABET[deps.randomInt(ALPHABET.length)]).join("");
  const line = await typed(deps, `To confirm, type ${code} and press Enter. Anything else cancels. This screen lapses in 10 minutes.`);
  if (line === undefined) return 1;
  if (line !== code) return (deps.say(CANCELLED), 1);
  const sent = await send(deps, { op: "approve", changeId, sha256: screen.sha256, stateHash: list.stateHash, ...answer }, "Confirmed.");
  if (sent.marked) deps.say(`It reads "${MARKED}".`);
  return sent.status;
}

async function reject(deps: Deps, changeId: string): Promise<number> {
  const list = await fetchList(deps);
  if (!list) return 1;
  const found = waitingChanges(list).find((c) => c.id === changeId);
  if (!found) return (deps.say(NO_SUCH), 1);
  deps.say(found.statement ? summary(found.statement) : `${changeId}  (cannot be read)`);
  deps.say("This rejects the waiting change. It gives no access.");
  if (!(await agreed(deps))) return 1;
  return (await send(deps, { op: "reject", changeId }, "Rejected.")).status;
}

async function disconnect(deps: Deps, user: string, service: string): Promise<number> {
  const what = `"${printable(service)}" for "${printable(user)}"`;
  deps.say(`This disconnects ${what}: its tools stop and its waiting changes are dropped.`);
  if (!(await agreed(deps))) return 1;
  const { status, error } = await send(deps, { op: "disconnect", user, service }, `Disconnected ${what}. Also revoke the key at the service.`);
  if (status && error !== REFUSAL.notConnected) deps.say(REVOKE);
  return status;
}

async function replaced(deps: Deps, user: string, service: string): Promise<number> {
  const list = await fetchList(deps);
  if (!list) return 1;
  const found = list.marked?.find((c) => c.user === user && c.service === service);
  if (!found) return (deps.say(`That service is not connected, or its key is not marked. ${NOTHING}`), 1);
  deps.say(`This removes the mark "${MARKED}".`);
  deps.say(`User ${quoted(user)}, service ${quoted(service)}`);
  for (const line of addressLines(found.address)) deps.say(line);
  for (const other of found.alsoUsedBy) {
    const waiting = other.changeId === undefined ? "" : `, waiting change ${printable(other.changeId)}`;
    const moved = other.moved ? " (moved from the wolf: marked again when approved)" : "";
    deps.say(`Also used by: user ${quoted(other.user)}, service ${quoted(other.service)}${waiting}${moved}`);
  }
  if (found.alsoUsedBy.length) deps.say("The declaration is about the key: all of these are meant.");
  deps.say("WARNING: If this is still the key the wolf had, the wolf may still know it.");
  deps.say("Continue only if you made a new key at the service, entered it in the console, confirmed it here and revoked the old one.");
  deps.say("This changes no access.");
  if (!(await agreed(deps))) return 1;
  return (await send(deps, { op: "replaced", user, service, stateHash: list.stateHash }, "Mark removed.")).status;
}

function checkPlace(deps: Deps): void {
  if (deps.sys.uid !== 0) throw new CheckFailed(`Run this as the administrator (root). ${NOTHING}`);
  for (const path of [deps.script, deps.node, dirname(deps.socket)]) {
    const unsafe = unsafePart(deps.sys, path);
    if (!unsafe) continue;
    const why = unsafe.missing ? "is missing" : "can be changed by someone other than root";
    throw new CheckFailed(`The helper's installation is not safe: "${printable(unsafe.part)}" ${why}. ${NOTHING}`);
  }
  const s = deps.sys.stat(deps.socket);
  if (s && (s.kind !== "other" || s.uid !== 0 || s.mode !== 0o600)) throw new CheckFailed(`${deps.socket} is not a socket that only root can open. ${NOTHING}`);
}

export async function confirm(argv: string[], raw: Deps): Promise<number> {
  const width = Math.max(raw.columns || 80, MIN_COLUMNS);
  const deps: Deps = {
    ...raw,
    say: (line) => wrap(line, width).forEach((part) => raw.say(part)),
    ask: (question, ms) => raw.ask(wrap(question, width).join("\n"), ms),
  };
  const [command, ...rest] = argv;
  const wants = { list: 0, approve: 1, reject: 1, disconnect: 2, replaced: 2 };
  if (command === undefined || !Object.hasOwn(wants, command) || rest.length !== wants[command as keyof typeof wants]) return (deps.say(USAGE), 1);
  try {
    checkPlace(deps);
  } catch (error) {
    if (!(error instanceof CheckFailed)) throw error;
    return (deps.say(error.message), 1);
  }
  if (command === "list") return showList(deps);
  if (!deps.terminal) return (deps.say(`This needs a real terminal. ${NOTHING}`), 1);
  if (command === "approve") return approve(deps, rest[0]!);
  if (command === "reject") return reject(deps, rest[0]!);
  if (command === "replaced") return replaced(deps, rest[0]!, rest[1]!);
  return disconnect(deps, rest[0]!, rest[1]!);
}
