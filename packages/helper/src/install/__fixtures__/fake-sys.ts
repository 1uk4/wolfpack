import { createHash, generateKeyPairSync } from "node:crypto";
import { dirname } from "node:path";
import type { Stat, Sys, Talk } from "../sys.js";

interface Node {
  kind: "file" | "dir" | "link" | "other";
  uid: number;
  mode: number;
  data: Buffer;
  target?: string;
  gid?: number;
}

export class Crash extends Error {}

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export const SOURCE = "/root/helper-files";

const SERVICE = "wolfpack-helper.service";
const SOCKET = "wolfpack-helper-confirm.socket";
const SERVICE_UNIT = "[Service]\nUser=wolfpack-helper\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\n";
const CONFIRM_SOCKET = "/run/wolfpack-helper-confirm.sock";

export function hubKey() {
  const { publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { pem, fingerprint: sha(publicKey.export({ type: "spki", format: "der" })) };
}

export class FakeMachine implements Sys {
  platform = "linux";
  arch = "x64";
  uid = 0;
  systemd = 252;
  files = new Map<string, Node>();
  users = new Map<string, { uid: number; gid?: number }>([["root", { uid: 0 }]]);
  groups = new Map<string, { gid: number; members: Set<string> }>();
  unlisted = new Set<string>();
  enabled = new Set<string>();
  running = new Map<string, string>();
  restarts: string[] = [];
  processes = new Map<string, { uid: number; groups: number[] }>();
  broken = new Set<string>();
  online = true;
  steps = 0;
  crashAt = Number.POSITIVE_INFINITY;
  inits: string[] = [];
  enrolments: { args: string[]; input: string; running: boolean }[] = [];
  enrolAnswer: { error?: string; helperId?: string; hubKey?: string; helperKeyFingerprint?: string; held?: { user: string; service: string }[] } = {};
  fingerprint: string | undefined;
  stuck = new Set<string>();
  misordered: string[] = [];

  constructor() {
    for (const path of ["/", "/root", "/etc", "/etc/systemd", "/etc/systemd/system", "/var", "/var/lib", "/usr", "/usr/local", "/usr/local/lib", "/run", "/run/systemd", "/run/systemd/system", "/proc"]) {
      this.put(path, { kind: "dir" });
    }
  }

  addWolf(user: string, uid: number) {
    this.users.set(user, { uid });
    this.startWolfd(user);
  }

  private startWolfd(user: string) {
    const { uid } = this.users.get(user)!;
    const groups = [...this.groups.values()].filter((g) => g.members.has(user)).map((g) => g.gid);
    this.processes.set(String(uid + 5000), { uid, groups });
  }

  private freeId(): number {
    const taken = new Set([...this.groups.values()].map((g) => g.gid).concat([...this.users.values()].map((u) => u.uid)));
    let id = 900;
    while (taken.has(id)) id++;
    return id;
  }

  put(path: string, node: Partial<Node>) {
    this.files.set(path, { kind: "file", uid: 0, mode: node.kind === "dir" ? 0o755 : 0o644, data: Buffer.alloc(0), ...node });
  }

  release(code: string, at = SOURCE): string {
    this.put(at, { kind: "dir", mode: 0o700 });
    const names = ["helper.mjs", "install.mjs", "confirm.mjs", SERVICE, SOCKET, "node-v22.21.1-linux-x64.tar.gz"];
    const sums = names.map((name) => {
      const unit = name === SERVICE ? `${SERVICE_UNIT}Sockets=${SOCKET}\n` : "";
      const data = Buffer.from(`${unit}# ${name} ${code}\n`);
      this.put(`${at}/${name}`, { data });
      return `${sha(data)}  ${name}\n`;
    });
    this.put(`${at}/SHA256SUMS`, { data: Buffer.from(sums.join("")) });
    return sha(sums.join(""));
  }

  private change() {
    if (++this.steps === this.crashAt) throw new Crash("interrupted");
  }

  withoutConfirmation(version: string) {
    const folder = `/usr/local/lib/wolfpack-helper/versions/${version}`;
    for (const name of ["confirm.mjs", SOCKET]) this.files.delete(`${folder}/${name}`);
    this.put(`${folder}/${SERVICE}`, { data: Buffer.from(SERVICE_UNIT) });
    this.put(`/etc/systemd/system/${SERVICE}`, { data: Buffer.from(SERVICE_UNIT) });
    for (const path of [`/etc/systemd/system/${SOCKET}`, "/usr/local/lib/wolfpack-helper/confirm.mjs", "/usr/local/lib/wolfpack-helper/confirm", CONFIRM_SOCKET]) {
      this.files.delete(path);
    }
    this.running.delete(SOCKET);
  }

  realpath(path: string): string {
    let out = "";
    for (const part of path.split("/").filter(Boolean)) {
      out = `${out}/${part}`;
      const node = this.files.get(out);
      if (node?.kind === "link") out = this.realpath(node.target!.startsWith("/") ? node.target! : `${dirname(out)}/${node.target}`);
    }
    return out || "/";
  }

  private parent(path: string): string {
    const folder = this.realpath(dirname(path));
    if (this.files.get(folder)?.kind !== "dir") throw new Error(`no folder for ${path}`);
    return `${folder === "/" ? "" : folder}/${path.slice(path.lastIndexOf("/") + 1)}`;
  }

  stat(path: string): Stat | undefined {
    const node = this.files.get(path) ?? this.files.get(this.realpath(path));
    return node && { kind: node.kind, uid: node.uid, gid: node.gid ?? 0, mode: node.mode };
  }

  read(path: string): Buffer {
    const proc = /^\/proc\/(\d+)\/status$/.exec(path);
    if (proc) {
      const p = this.processes.get(proc[1]!);
      if (!p) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
      return Buffer.from(`Uid:\t${p.uid}\t${p.uid}\nGroups:\t${p.groups.join(" ")} \n`);
    }
    const node = this.files.get(this.realpath(path));
    if (node?.kind !== "file") throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
    return node.data;
  }

  readlink(path: string): string {
    const node = this.files.get(path);
    if (node?.kind !== "link") throw new Error(`no link ${path}`);
    return node.target!;
  }

  list(path: string): string[] {
    const prefix = `${this.realpath(path)}/`;
    return [...this.files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/")).map((p) => p.slice(prefix.length));
  }

  mkdir(path: string, mode: number, owner = { uid: 0, gid: 0 }) {
    if (!this.files.has(dirname(path))) this.mkdir(dirname(path), 0o755);
    if (!this.files.has(path)) {
      this.change();
      this.put(this.parent(path), { kind: "dir", mode: 0o700 });
    }
    this.change();
    Object.assign(this.files.get(path)!, { ...owner, mode });
  }

  write(path: string, data: string | Uint8Array, mode: number) {
    this.change();
    this.put(this.parent(path), { mode, data: Buffer.from(data) });
  }

  create(path: string, mode: number) {
    if (this.files.has(path)) return;
    this.change();
    this.put(this.parent(path), { mode });
  }

  copy(from: string, to: string, mode: number) {
    this.write(to, this.read(from), mode);
  }

  link(target: string, path: string) {
    this.change();
    this.put(this.parent(path), { kind: "link", target });
  }

  rename(from: string, to: string) {
    this.change();
    for (const [path, node] of [...this.files]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      this.files.delete(path);
      this.files.set(to + path.slice(from.length), node);
    }
  }

  remove(path: string) {
    if (!this.files.has(path)) return;
    this.change();
    for (const p of [...this.files.keys()]) if (p === path || p.startsWith(`${path}/`)) this.files.delete(p);
  }

  private wolfOf(unit: string): string | undefined {
    const uid = /^user@(\d+)/.exec(unit)?.[1];
    return uid ? [...this.users].find(([, u]) => String(u.uid) === uid)?.[0] : `wolf-${/^wolfd@(.+)\.service$/.exec(unit)?.[1]}`;
  }

  private mainPid(unit: string): number {
    const uid = this.users.get(this.wolfOf(unit) ?? "")?.uid;
    return uid !== undefined && this.processes.has(String(uid + 5000)) ? uid + 5000 : 0;
  }

  clock = 0;
  deaf = new Set<string>();
  flooded = new Set<string>();

  async sleep(ms: number) {
    this.clock += ms;
  }

  now() {
    return this.clock;
  }

  socketFaults = new Map<string, { user: string; node: Partial<Node> | "none" }[]>();

  locks = new Set<string>();
  get locked() {
    return this.locks.size > 0;
  }
  log: string[] = [];

  async lock(path: string) {
    if (this.locks.has(path)) return "busy" as const;
    this.locks.add(path);
    this.log.push(`lock ${path}`);
    return () => {
      this.locks.delete(path);
      this.log.push("unlock");
    };
  }

  async socket(path: string, line?: string) {
    if (!this.helperWorks() || this.flooded.has(path.split("/").at(-2)!)) return undefined;
    return line === undefined ? "" : JSON.stringify({ ok: true, ready: true });
  }

  private listen(code: string) {
    const { wolves } = JSON.parse(this.read("/etc/wolfpack-helper/config.json").toString()) as { wolves: { user: string }[] };
    for (const { user } of wolves) {
      const path = `/run/wolfpack-helper/${user}/helper.sock`;
      this.files.delete(path);
      const gid = this.groups.get(`wfh-${user}`)?.gid;
      const fault = this.socketFaults.get(code.split(" ").at(-1)!)?.find((f) => f.user === user)?.node;
      if (gid === undefined || fault === "none") continue;
      this.put(path, { kind: "other", uid: this.users.get("wolfpack-helper")!.uid, gid, mode: 0o660, ...fault });
    }
  }

  private helperWorks(): boolean {
    const code = this.running.get("wolfpack-helper.service");
    return code !== undefined && !this.broken.has(code.split(" ").at(-1)!.trim());
  }

  private start(unit: string) {
    if (unit === SOCKET) {
      if (this.running.has(SERVICE)) return void this.misordered.push("socket started while the service runs");
      if (!this.files.has(`/etc/systemd/system/${SOCKET}`)) return;
      this.put(CONFIRM_SOCKET, { kind: "other", mode: 0o600 });
      return void this.running.set(unit, "on");
    }
    if (unit !== SERVICE) return void this.running.set(unit, "on");
    if (this.read(`/etc/systemd/system/${SERVICE}`).toString().includes(`Sockets=${SOCKET}`)) {
      if (!this.running.has(SOCKET)) {
        this.running.delete(SERVICE);
        this.start(SOCKET);
      }
      if (!this.running.has(SOCKET)) return;
    }
    const code = this.read("/usr/local/lib/wolfpack-helper/helper.mjs").toString().trim();
    this.running.set(unit, code);
    this.listen(code);
  }

  asOthers: string[] = [];

  private stop(unit: string) {
    if (unit === SERVICE && this.running.has(SOCKET)) this.misordered.push("service stopped before its socket");
    this.running.delete(unit);
    if (unit === SOCKET) this.running.delete(SERVICE);
  }

  run(command: string, args: string[], quiet?: boolean, input?: string): { status: number; stdout: string } {
    if (command === "setsid" && args.includes("runuser")) return this.run("runuser", args.slice(args.indexOf("runuser") + 1), quiet, input);
    if (command === "runuser") this.asOthers.push(args.join(" "));
    const ok = (stdout = "") => ({ status: 0, stdout });
    const failed = { status: 1, stdout: "" };
    const name = args.at(-1)!;
    if (command === "getent") {
      const [kind, key] = args as [string, string];
      const row = (n: string) => `${n}:x:${this.users.get(n)!.uid}:${this.users.get(n)!.gid ?? this.users.get(n)!.uid}::/home/${n}:/bin/sh\n`;
      if (kind === "passwd" && key === undefined) return ok([...this.users.keys()].filter((n) => !this.unlisted.has(n)).map(row).join(""));
      if (kind === "group" && key === undefined) {
        return ok([...this.groups].map(([n, g]) => `${n}:x:${g.gid}:${[...g.members].join(",")}\n`).join(""));
      }
      const group = this.groups.get(key);
      if (kind === "passwd") return this.users.has(key) ? ok(row(key)) : failed;
      return group ? ok(`${key}:x:${group.gid}:${[...group.members].join(",")}\n`) : { status: 2, stdout: "" };
    }
    if (command === "id") {
      const user = this.users.get(name);
      if (!user) return failed;
      const more = [...this.groups.values()].filter((g) => g.members.has(name)).map((g) => g.gid);
      return ok(`${[user.gid ?? user.uid, ...more].join(" ")}\n`);
    }
    if (command === "systemctl" && args[0] === "--version") return ok(`systemd ${this.systemd} (${this.systemd}.1)\n`);
    if (command === "systemctl" && args.includes("MainPID")) return ok(`${this.mainPid(name)}\n`);
    if (command === "systemctl" && args.includes("User")) return ok("\n");
    if (command === "systemctl" && (args[0] === "list-units" || args[0] === "list-unit-files")) return ok();
    if (command === "systemctl" && args[0] === "show") return ok("0\n");
    if (command === "systemctl" && (args[0] === "disable" || args[0] === "stop") && this.stuck.has(name)) return failed;
    if (command === "systemctl" && args[0] === "is-active") {
      return (name === SOCKET ? this.running.has(SOCKET) : this.helperWorks()) ? ok("active\n") : failed;
    }
    if (command === "runuser" && args.includes("probe")) {
      const user = args[1]!;
      if (this.deaf.has(user)) this.clock += 5000;
      return this.helperWorks() && !this.deaf.has(user) && !this.flooded.has(user) ? ok() : failed;
    }
    if (command === "systemd-run") return this.online ? ok() : failed;
    if (command === "tar") {
      const out = `${args[3]}/${name}`;
      this.mkdir(dirname(dirname(out)), 0o700);
      this.mkdir(dirname(out), 0o700);
      this.write(out, `node from ${args[1]}`, 0o755);
      return ok();
    }
    this.change();
    if (command === "useradd") {
      const id = this.freeId();
      this.users.set(name, { uid: id, gid: id });
      this.groups.set(name, { gid: id, members: new Set() });
    } else if (command === "groupadd") this.groups.set(name, { gid: this.freeId(), members: new Set() });
    else if (command === "usermod") this.groups.get(args[1]!)!.members.add(name);
    else if (command === "gpasswd") this.groups.get(name)!.members.delete(args[1]!);
    else if (command === "groupdel") this.groups.delete(name);
    else if (command === "userdel") {
      this.users.delete(name);
      this.groups.delete(name);
    } else if (command === "runuser" && args.includes("init")) {
      const state = "/var/lib/wolfpack-helper";
      if (this.files.has(`${state}/state.json`) || this.files.has(`${state}/machine-key.pk8`)) return failed;
      const { helperId } = JSON.parse(this.read("/etc/wolfpack-helper/config.json").toString());
      this.write(`${state}/machine-key.pk8`, "key", 0o600);
      this.write(`${state}/state.json`, JSON.stringify({ helperId, users: [] }), 0o600);
      this.inits.push(helperId);
      return ok("PUBLICKEY\n");
    } else if (command === "runuser" && args.includes("fingerprint")) {
      return this.fingerprint ? ok(`${this.fingerprint}\n`) : failed;
    } else if (command === "runuser" && args.includes("enrol")) {
      this.enrolments.push({ args, input: input ?? "", running: this.running.has(SERVICE) });
      return { status: this.enrolAnswer.error ? 1 : 0, stdout: `${JSON.stringify(this.enrolAnswer)}\n` };
    } else if (command === "systemctl") {
      const [verb] = args;
      if (verb === "enable") {
        this.enabled.add(name);
        if (args.includes("--now")) this.start(name);
      } else if (verb === "disable") {
        this.enabled.delete(name);
        this.stop(name);
      } else if (verb === "stop") this.stop(name);
      else if (verb === "restart" || verb === "start") this.start(name);
      else if (verb === "try-restart") {
        this.restarts.push(name);
        const wolf = this.wolfOf(name);
        if (wolf && this.users.has(wolf)) this.startWolfd(wolf);
      }
    }
    return ok();
  }

  snapshot() {
    const groupName = (gid = 0) => [...this.groups].find(([, g]) => g.gid === gid)?.[0] ?? gid;
    const sameId = (text: string) => text.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>");
    const files = [...this.files]
      .filter(([path]) => !path.startsWith("/root/") && !path.startsWith("/run/") && !path.startsWith("/var/lib/wolfpack-helper-install/staging"))
      .map(([path, n]) => `${path} ${n.kind} ${n.uid}:${groupName(n.gid)} ${n.mode.toString(8)} ${n.target ?? ""}${sameId(n.data.toString())}`)
      .sort();
    const groups = [...this.groups].map(([g, v]) => `${g}:${[...v.members].sort().join(",")}`).sort();
    const running = [...this.running].map(([unit, code]) => `${unit} ${code}`).sort();
    return { files, users: [...this.users.keys()].sort(), groups, enabled: [...this.enabled].sort(), running };
  }
}

export function script(answers: Record<string, string>): Talk & { said: string[] } {
  const said: string[] = [];
  return {
    said,
    say: (line) => void said.push(line),
    async ask(question) {
      said.push(question);
      const key = Object.keys(answers).find((k) => question.includes(k));
      return key === undefined ? "" : answers[key]!;
    },
  };
}
