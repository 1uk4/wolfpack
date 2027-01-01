import { join } from "node:path";
import { CONFIRM, CONFIRM_SOCKET, HELPER_USER, LIB, RUN, SOCKET_UNIT, UNITS } from "./layout.js";
import type { Deploy } from "./record.js";
import { printable, Refusal, type Sys, TOO_LONG } from "./sys.js";

export function must(sys: Sys, command: string, args: string[], failure: string): string {
  const ran = sys.run(command, args);
  if (ran.status !== 0) throw new Refusal(failure);
  return ran.stdout;
}

export function asUser(sys: Sys, user: string, command: string[], seconds = 30, quiet = false, input?: string): ReturnType<Sys["run"]> {
  return sys.run("setsid", ["-w", "timeout", "-k", "5", String(seconds), "runuser", "-u", user, "--", ...command], quiet, input);
}

export function passwd(sys: Sys, user: string): { uid: number; gid: number } | undefined {
  const ran = sys.run("getent", ["passwd", user]);
  const fields = ran.stdout.trim().split(":");
  return ran.status === 0 ? { uid: Number(fields[2]), gid: Number(fields[3]) } : undefined;
}

export function group(sys: Sys, name: string): { gid: number; members: string[] } | undefined {
  const ran = sys.run("getent", ["group", name]);
  const fields = ran.stdout.trim().split(":");
  return ran.status === 0 ? { gid: Number(fields[2]), members: (fields[3] ?? "").split(",").filter(Boolean) } : undefined;
}

export const groupOf = (user: string) => `wfh-${user}`;

export function primaryMembers(sys: Sys, gid: number): string[] {
  return must(sys, "getent", ["passwd"], "The list of accounts could not be read. Nothing was changed.")
    .split("\n")
    .map((line) => line.split(":"))
    .filter((fields) => Number(fields[3]) === gid)
    .map((fields) => fields[0]!);
}

export function strangers(sys: Sys, name: string): string | undefined {
  const found = group(sys, name);
  if (!found) return undefined;
  const allowed = name === HELPER_USER ? HELPER_USER : name.slice("wfh-".length);
  const others = [...new Set([...found.members, ...primaryMembers(sys, found.gid)])].filter((member) => member !== allowed);
  return others.length ? `The group ${name} has members that do not belong there: ${printable(others.join(", "))}.` : undefined;
}

export const REMOVE_STRANGERS = "Take them out with gpasswd -d, or give them another primary group with usermod -g, and find out who added them.";

export function requireMembers(sys: Sys, names: string[]): void {
  for (const name of names) {
    const found = strangers(sys, name);
    if (found) throw new Refusal(`${found} Nothing was changed. ${REMOVE_STRANGERS} Then run this again.`);
  }
}

export function emptyGroup(sys: Sys, name: string, failure: string): void {
  for (const user of group(sys, name)?.members ?? []) must(sys, "gpasswd", ["-d", user, name], failure);
}

export function restartTargets(sys: Sys, layout: Deploy["layout"], users: string[]): string[] {
  return users.map((user) => (layout === "server" ? `wolfd@${user.slice("wolf-".length)}.service` : `user@${passwd(sys, user)!.uid}.service`));
}

export function accessOf(sys: Sys, layout: Deploy["layout"], user: string): "ok" | "missing" | "not running" {
  if (!passwd(sys, user)) return "not running";
  const [unit] = restartTargets(sys, layout, [user]);
  const pid = Number(sys.run("systemctl", ["show", "-p", "MainPID", "--value", unit!]).stdout.trim());
  if (!pid) return "not running";
  try {
    const status = sys.read(`/proc/${pid}/status`).toString();
    const groups = /^Groups:(.*)$/m.exec(status)?.[1]?.trim().split(/\s+/).map(Number) ?? [];
    return groups.includes(group(sys, groupOf(user))!.gid) ? "ok" : "missing";
  } catch {
    return "not running";
  }
}

const SANDBOX = new Set([
  "User",
  "Group",
  "NoNewPrivileges",
  "ProtectSystem",
  "ProtectHome",
  "PrivateTmp",
  "PrivateDevices",
  "ProtectProc",
  "RestrictNamespaces",
  "LockPersonality",
  "CapabilityBoundingSet",
  "RestrictAddressFamilies",
  "SystemCallArchitectures",
  "SystemCallFilter",
  "SystemCallErrorNumber",
]);

function connectsOut(sys: Sys, { host, port }: Deploy["address"]): boolean {
  const properties = sys
    .read(join(UNITS, "wolfpack-helper.service"))
    .toString("utf8")
    .split("\n")
    .filter((line) => SANDBOX.has(line.split("=")[0]!))
    .flatMap((line) => ["-p", line]);
  const probe = [join(LIB, "node"), join(LIB, "install.mjs"), "connect", host, String(port)];
  return sys.run("systemd-run", ["--quiet", "--wait", "--pipe", "--collect", ...properties, "--", ...probe]).status === 0;
}

export function reaches(sys: Sys, user: string): boolean {
  const probe = [join(LIB, "node"), join(LIB, "install.mjs"), "probe", `${RUN}/${user}/helper.sock`];
  return asUser(sys, user, probe, 5, true).status === 0;
}

export function socketState(sys: Sys, user: string): "good" | "wrong" | "missing" {
  const found = sys.stat(`${RUN}/${user}/helper.sock`);
  if (!found) return "missing";
  const owner = passwd(sys, HELPER_USER)?.uid;
  const right = found.kind === "other" && found.uid === owner && found.gid === group(sys, groupOf(user))?.gid && found.mode === 0o660;
  return right ? "good" : "wrong";
}

async function until(sys: Sys, deadline: number, attempt: () => Promise<boolean>): Promise<boolean> {
  while (!(await attempt())) {
    if (sys.now() >= deadline) return false;
    await sys.sleep(200);
  }
  return true;
}

async function ready(sys: Sys): Promise<boolean> {
  const line = await sys.socket(`${RUN}/operator.sock`, JSON.stringify({ op: "status" }));
  if (line === TOO_LONG) throw new TooLong();
  try {
    const reply = JSON.parse(line ?? "") as { ok?: boolean; ready?: boolean };
    return reply.ok === true && reply.ready === true;
  } catch {
    return false;
  }
}

class TooLong extends Error {}

export const confirms = (sys: Sys, version: string): boolean => Boolean(sys.stat(join(LIB, "versions", version, CONFIRM)));

export function rootChannelProblem(sys: Sys, deploy: Deploy): string | undefined {
  if (!confirms(sys, deploy.version)) return undefined;
  const s = sys.stat(CONFIRM_SOCKET);
  const open = sys.run("systemctl", ["is-active", SOCKET_UNIT]).status === 0;
  if (open && s?.kind === "other" && s.uid === 0 && s.mode === 0o600) return undefined;
  return "the socket for confirming changes, which only root can open, is missing or not safe";
}

/** What problemWith says when everything else is good: the connection test is its last check. */
export const unreachable = ({ host, port }: Deploy["address"]) => `the helper could not connect to ${host}:${port}`;

export async function problemWith(sys: Sys, deploy: Deploy): Promise<string | undefined> {
  const deadline = sys.now() + 20_000;
  try {
    if (!(await until(sys, deadline, () => ready(sys)))) return "the helper does not answer";
  } catch (error) {
    if (error instanceof TooLong) return "the helper's answer is over 4 MiB";
    throw error;
  }
  const channel = rootChannelProblem(sys, deploy);
  if (channel) return channel;
  const users = deploy.wolves.map((w) => w.user).filter((user) => passwd(sys, user));
  const states = () => users.map((user) => ({ user, state: socketState(sys, user) }));
  await until(sys, deadline, async () => states().every((s) => s.state === "good"));
  const found = states();
  const wrong = found.find((s) => s.state === "wrong");
  if (wrong) return `the socket for ${wrong.user} has the wrong owner, group or mode`;
  if (found.length && found.every((s) => s.state === "missing")) return "the helper made no socket for any agent";
  await sys.sleep(2000);
  const restarts = sys.run("systemctl", ["show", "-p", "NRestarts", "--value", "wolfpack-helper.service"]).stdout.trim();
  if (restarts !== "0" || sys.run("systemctl", ["is-active", "wolfpack-helper.service"]).status !== 0) return "the helper keeps stopping";
  if (!connectsOut(sys, deploy.address)) return unreachable(deploy.address);
  return undefined;
}
