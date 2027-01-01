import { join } from "node:path";
import { CONFIRM_SOCKET, HELPER_USER, RUN, SOCKET_UNIT, STATE, UNITS, WORK } from "./layout.js";
import { lockInstaller } from "./lock.js";
import { emptyGroup, group, must, passwd, primaryMembers } from "./machine.js";
import { removeProgram, removeSettings } from "./own-files.js";
import { requireMachine } from "./preflight.js";
import { loadRecord, RECORD, saveRecord } from "./record.js";
import { sayKeptGroups } from "./report-lines.js";
import { printable, Refusal, type Sys, type Talk } from "./sys.js";

const command = (keepState: boolean) => (keepState ? "uninstall --keep-state" : "uninstall");

function requireGroupRemovable(sys: Sys): void {
  const helpers = group(sys, HELPER_USER);
  const others = helpers ? primaryMembers(sys, helpers.gid).filter((name) => name !== HELPER_USER) : [];
  if (others.length) {
    throw new Refusal(
      printable(
        `${others.join(", ")} has ${HELPER_USER} as its primary group, so that group could not be removed. Nothing was changed. Give it another one with usermod -g, then run uninstall again.`,
      ),
    );
  }
}

function stop(sys: Sys, unit: string, verb: string[], again: string): void {
  if (!sys.stat(join(UNITS, unit))) return;
  must(
    sys,
    "systemctl",
    [...verb, unit],
    `${unit} could not be stopped, so nothing of it was deleted. Look at \`journalctl -u ${unit}\`, then run ${again} again.`,
  );
}

export async function uninstall(sys: Sys, talk: Talk, { keepState = false }: { keepState?: boolean }): Promise<void> {
  requireMachine(sys);
  const release = await lockInstaller(sys);
  try {
    await uninstallHelper(sys, talk, keepState);
  } finally {
    release();
  }
}

async function uninstallHelper(sys: Sys, talk: Talk, keepState: boolean): Promise<void> {
  const record = loadRecord(sys);
  if (!record || !(record.done || record.pending || record.removing || record.initialized)) {
    if (!record) sys.remove(WORK);
    talk.say("The helper is not installed. Nothing was changed.");
    sayKeptGroups(talk, record?.groups ?? []);
    return;
  }
  if (!keepState) requireGroupRemovable(sys);
  talk.say(
    keepState
      ? "This removes the helper. Its stored keys stay on this computer, for a later install."
      : "This removes the helper and deletes its stored keys. Your services stop working for your agents until you set them up again.",
  );
  talk.say(
    `If this is cut off, run it again. Should the installed program be gone by then, run it from the folder of the installed version (see the install guide): /root/helper-tools/node <that folder>/install.mjs uninstall${keepState ? " --keep-state" : ""}`,
  );
  if ((await talk.ask("Type yes to continue:")).trim().toLowerCase() !== "yes") throw new Refusal("Stopped. Nothing was changed.");
  record.removing = true;
  record.keeping = keepState;
  saveRecord(sys, record);
  sys.run("systemctl", ["daemon-reload"]);
  const again = command(keepState);
  const failed = `Run ${again} again.`;
  stop(sys, SOCKET_UNIT, ["stop"], again);
  stop(sys, "wolfpack-helper.service", ["disable", "--now", "--quiet"], again);
  for (const name of record.groups) emptyGroup(sys, name, `The group ${name} could not be emptied. ${failed}`);
  const left = removeSettings(sys);
  sys.run("systemctl", ["daemon-reload"]);
  for (const path of [RUN, CONFIRM_SOCKET, join(WORK, "staging")]) sys.remove(path);
  if (!keepState) {
    sys.remove(STATE);
    if (passwd(sys, HELPER_USER)) must(sys, "userdel", [HELPER_USER], `The user ${HELPER_USER} could not be removed. ${failed}`);
    if (group(sys, HELPER_USER)) must(sys, "groupdel", [HELPER_USER], `The group ${HELPER_USER} could not be removed. ${failed}`);
  }
  left.unshift(...removeProgram(sys));
  if (keepState) saveRecord(sys, { format: 1, groups: record.groups, initialized: record.initialized });
  else if (record.groups.length) saveRecord(sys, { format: 1, groups: record.groups });
  else {
    sys.remove(RECORD);
    sys.remove(WORK);
  }
  talk.say("Done. Your agents keep running.");
  if (left.length) talk.say(printable(`These files were not put there by the installer and stay: ${left.join(", ")}. Remove them before installing again.`));
  sayKeptGroups(talk, record.groups);
}
