import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  CONFIRM,
  CONFIRM_SOCKET,
  CURRENT_FILES,
  DROP_IN,
  ETC,
  HELPER_USER,
  LAUNCHER,
  LAUNCHER_TEXT,
  LIB,
  SOCKET_UNIT,
  STATE,
  UNIT_FILES,
  UNITS,
} from "./layout.js";
import { asUser, confirms, emptyGroup, group, groupOf, must, passwd, requireMembers } from "./machine.js";
import { type Deploy, type Installed, saveRecord } from "./record.js";
import { unsafePart } from "./source.js";
import { printable, Refusal, type Sys, type Talk } from "./sys.js";

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const FAILED = "Run the same command again. If it fails again, look at `journalctl -u wolfpack-helper`.";

function accounts(sys: Sys, record: Installed, deploy: Deploy): void {
  requireMembers(sys, [HELPER_USER, ...record.groups]);
  if (!passwd(sys, HELPER_USER)) {
    const options = ["--system", "--user-group", "--no-create-home", "--home-dir", STATE, "--shell", "/usr/sbin/nologin"];
    must(sys, "useradd", [...options, HELPER_USER], `The user ${HELPER_USER} could not be created. ${FAILED}`);
  }
  const wanted = deploy.wolves.map((w) => groupOf(w.user));
  for (const { user } of deploy.wolves) {
    const name = groupOf(user);
    if (!record.groups.includes(name)) {
      record.groups.push(name);
      saveRecord(sys, record);
    }
    if (!group(sys, name)) must(sys, "groupadd", ["--system", name], `The group ${name} could not be created. ${FAILED}`);
    if (passwd(sys, user) && !group(sys, name)!.members.includes(user))
      must(sys, "usermod", ["-aG", name, user], `${user} could not be added to ${name}. ${FAILED}`);
  }
  for (const name of record.groups.filter((g) => !wanted.includes(g))) emptyGroup(sys, name, `The group ${name} could not be emptied. ${FAILED}`);
}

function stopHelper(sys: Sys): void {
  for (const unit of [SOCKET_UNIT, "wolfpack-helper.service"]) {
    if (sys.stat(join(UNITS, unit))) must(sys, "systemctl", ["stop", unit], `${unit} could not be stopped. ${FAILED}`);
  }
}

function requireRootsAlone(sys: Sys, paths: string[]): void {
  for (const path of paths) {
    const unsafe = unsafePart(sys, path);
    if (unsafe) {
      throw new Refusal(
        `${unsafe.part} is not root's alone, so the program that confirms changes would refuse to start. Fix it with: chown root:root ${unsafe.part} && chmod 755 ${unsafe.part} , then run this again.`,
      );
    }
  }
}

const programFiles = (version: string) => [CONFIRM, "node"].map((name) => join(LIB, "versions", version, name));

function program(sys: Sys, version: string): void {
  const folder = join(LIB, "versions", version);
  const has = (name: string) => Boolean(sys.stat(join(folder, name)));
  const gone = [
    ...CURRENT_FILES.filter((name) => !has(name)).map((name) => join(LIB, name)),
    ...UNIT_FILES.filter((name) => !has(name)).map((name) => join(UNITS, name)),
    ...(confirms(sys, version) ? [] : [LAUNCHER, CONFIRM_SOCKET]),
  ];
  for (const path of gone.flatMap((p) => [p, `${p}.new`])) sys.remove(path);
  sys.link(`versions/${version}`, join(LIB, "current"));
  for (const name of CURRENT_FILES.filter(has)) sys.link(`current/${name}`, join(LIB, name));
  for (const unit of UNIT_FILES.filter(has)) sys.copy(join(folder, unit), join(UNITS, unit), 0o644);
  if (!confirms(sys, version)) return;
  sys.write(LAUNCHER, LAUNCHER_TEXT, 0o755);
  requireRootsAlone(sys, [...programFiles(version), LAUNCHER]);
}

function files(sys: Sys, deploy: Deploy, helperId: string): void {
  for (const dir of [LIB, ETC, DROP_IN]) sys.mkdir(dir, 0o755);
  const { uid, gid } = passwd(sys, HELPER_USER)!;
  sys.mkdir(STATE, 0o700, { uid, gid });
  program(sys, deploy.version);
  sys.write(join(DROP_IN, "groups.conf"), `[Service]\nSupplementaryGroups=${deploy.wolves.map((w) => groupOf(w.user)).join(" ")}\n`, 0o644);
  const { hostId, hubKey, wolves } = deploy;
  sys.write(join(ETC, "config.json"), json({ format: 1, hostId, helperId, hubKey, wolves }), 0o644);
}

function init(sys: Sys, talk: Talk, record: Installed, helperId: string): void {
  sys.run("systemctl", ["stop", "wolfpack-helper.service"]);
  for (const name of sys.list(STATE)) sys.remove(join(STATE, name));
  const ran = asUser(sys, HELPER_USER, [join(LIB, "node"), join(LIB, "helper.mjs"), "init"]);
  if (ran.status !== 0) throw new Refusal(`The helper could not create its key. ${FAILED}`);
  const publicKey = printable(ran.stdout.trim());
  record.initialized = helperId;
  saveRecord(sys, record);
  talk.say(`The helper's public key, which the hub needs: ${publicKey}`);
  talk.say(`The helper's id: ${helperId}`);
}

export function apply(sys: Sys, talk: Talk, record: Installed, deploy: Deploy): void {
  const kept = record.initialized !== undefined && sys.list(STATE).length > 0;
  const helperId = kept ? record.initialized! : randomUUID();
  if (confirms(sys, deploy.version)) requireRootsAlone(sys, programFiles(deploy.version));
  accounts(sys, record, deploy);
  stopHelper(sys);
  files(sys, deploy, helperId);
  must(sys, "systemctl", ["daemon-reload"], `systemd did not reload. ${FAILED}`);
  if (!kept) init(sys, talk, record, helperId);
  must(sys, "systemctl", ["enable", "--quiet", "wolfpack-helper.service"], `The helper could not be set to start at boot. ${FAILED}`);
  sys.run("systemctl", ["reset-failed", "wolfpack-helper.service"]);
  sys.run("systemctl", ["reset-failed", SOCKET_UNIT]);
  sys.run("systemctl", ["restart", "wolfpack-helper.service"]);
}
