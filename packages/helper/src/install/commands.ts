import { createHash, createPublicKey } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { EnrolAnswerSchema } from "../enrol-answer.js";
import { boundTo } from "../state.js";
import { sameList } from "../statement.js";
import { apply } from "./apply.js";
import { HELPER_USER, HUB_BEHIND, HUB_REFUSED, LIB, SOCKET_UNIT, STATE, SUMS, UNIT_FILES, UNITS, WORK } from "./layout.js";
import { lockInstaller } from "./lock.js";
import {
  accessOf,
  asUser,
  confirms,
  groupOf,
  must,
  problemWith,
  REMOVE_STRANGERS,
  requireMembers,
  restartTargets,
  rootChannelProblem,
  strangers,
  unreachable,
} from "./machine.js";
import { agreeToRestart, requireFreeGroups, requireMachine, requireSafeDestinations, requireUnused } from "./preflight.js";
import { askSettings, askWolves } from "./questions.js";
import { type Deploy, type Installed, loadRecord, saveRecord } from "./record.js";
import { sayAccess, sayAdmins, sayKeptGroups, sayLimits, saySettings } from "./report-lines.js";
import { stageVersion } from "./source.js";
import { printable, Refusal, type Sys, type Talk } from "./sys.js";

const uninstallFirst = (record: Installed) => `An uninstall was not finished. Run uninstall${record.keeping ? " --keep-state" : ""} again first.`;

async function locked<T>(sys: Sys, act: () => Promise<T>): Promise<T> {
  const release = await lockInstaller(sys);
  try {
    return await act();
  } finally {
    release();
  }
}

async function restart(sys: Sys, talk: Talk, deploy: Deploy, users: string[]): Promise<void> {
  if (!users.length) return;
  for (const unit of restartTargets(sys, deploy.layout, users)) {
    if (sys.run("systemctl", ["try-restart", unit]).status !== 0) talk.say(`${unit} could not be restarted. Restart this computer.`);
  }
  for (let attempt = 0; attempt < 60 && users.some((user) => accessOf(sys, deploy.layout, user) !== "ok"); attempt++) await sys.sleep(1000);
}

function prune(sys: Sys, record: Installed): void {
  for (const version of sys.list(join(LIB, "versions"))) {
    if (version !== record.done!.version && version !== record.previous) sys.remove(join(LIB, "versions", version));
  }
}

function finish(sys: Sys, talk: Talk, record: Installed, deploy: Deploy): void {
  const fresh = !record.done;
  record.done = deploy;
  delete record.pending;
  saveRecord(sys, record);
  prune(sys, record);
  sayAccess(sys, talk, deploy);
  talk.say("The helper is installed and working.");
  sayLimits(sys, talk, deploy);
  if (fresh) saySettings(talk);
  sayUnlinked(sys, talk, record, deploy);
}

const Link = z.object({ bound: z.string() });

const deadAddress = (problem: string) =>
  `Warning: ${problem}, the address for the connection test. The other checks of the helper passed. To change that address, run uninstall --keep-state and then install again.`;

/** The running helper calls the hub only over a link made for the settings it has now. Silent where enrol would refuse. */
function sayUnlinked(sys: Sys, talk: Talk, record: Installed, { hostId, hubKey, wolves }: Deploy): void {
  if (!record.done || record.removing) return;
  try {
    const { bound } = Link.parse(JSON.parse(sys.read(join(STATE, "link.json")).toString("utf8")));
    if (bound === boundTo({ format: 1, hostId, helperId: record.initialized!, hubKey: createPublicKey(hubKey), wolves })) return;
  } catch {}
  talk.say(`Run enrol with a new code from the hub: ${LIB}/node ${LIB}/install.mjs enrol. Until then the helper does not call the hub.`);
}

function atRisk(from: Deploy, to: Deploy): string | undefined {
  const lost = from.wolves.filter((old) => {
    const next = to.wolves.find((w) => w.user === old.user);
    return !next || !sameList([...old.wolfIds].sort(), [...next.wolfIds].sort());
  });
  if (!lost.length) return undefined;
  return lost.map((w) => `${w.user} (agents: ${w.wolfIds.join(", ")})`).join("; ");
}

const MAY_BE_GONE = "may have been deleted: check them and set them up again if they are missing. Users:";

async function change(sys: Sys, talk: Talk, record: Installed, next: Deploy): Promise<void> {
  const old = record.done!;
  record.pending = next;
  saveRecord(sys, record);
  let problem: string | undefined;
  try {
    apply(sys, talk, record, next);
    problem = await problemWith(sys, next);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    problem = error.message;
  }
  if (problem) {
    let back = "The code and settings were put back, and the previous version is running again.";
    try {
      await restore(sys, talk, record);
      sayUnlinked(sys, talk, record, old);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      back = error.message;
    }
    const before = atRisk(old, next);
    const since = atRisk(next, old);
    throw new Refusal(
      `The change did not work: ${problem}. ${back}${before ? ` Services stored for these Linux users ${MAY_BE_GONE} ${before}.` : ""}${since ? ` Services stored for these Linux users since that change ${MAY_BE_GONE} ${since}.` : ""}`,
    );
  }
  const added = next.wolves.map((w) => w.user).filter((user) => !old.wolves.some((w) => w.user === user));
  await restart(sys, talk, next, added);
  if (next.version !== old.version) record.previous = old.version;
  finish(sys, talk, record, next);
  const removed = old.wolves.filter((w) => !next.wolves.some((n) => n.user === w.user));
  sayKeptGroups(
    talk,
    removed.map((w) => groupOf(w.user)),
  );
}

function unfinished(sys: Sys, done: Deploy): string {
  const running = sys.run("systemctl", ["is-active", "wolfpack-helper.service"]).status === 0 ? "running" : "not running";
  return `Stopped. The change is not finished. The helper is ${running}, with some or all of the new files and settings in place. To go back to version ${done.version} as it was before, run: ${rollbackTo(done.version)}`;
}

async function restore(sys: Sys, talk: Talk, record: Installed): Promise<void> {
  const done = record.done!;
  const lost = done.wolves
    .map((w) => w.user)
    .filter((user) => !record.pending?.wolves.some((w) => w.user === user) && accessOf(sys, done.layout, user) === "missing");
  if (lost.length) await agreeToRestart(sys, talk, done.layout, lost, unfinished(sys, done));
  apply(sys, talk, record, done);
  const problem = await problemWith(sys, done);
  if (problem === unreachable(done.address)) {
    talk.say(deadAddress(problem));
  } else if (problem) {
    throw new Refusal(
      `The previous version was put back but does not work either: ${problem}. The helper is not usable. Look at \`journalctl -u wolfpack-helper\`.`,
    );
  }
  await restart(sys, talk, done, lost);
  sayAccess(sys, talk, done);
  sayAdmins(sys, talk, done);
  delete record.pending;
  saveRecord(sys, record);
  prune(sys, record);
}

async function working(sys: Sys, talk: Talk, refuse?: (record: Installed) => void): Promise<Installed> {
  requireMachine(sys);
  requireSafeDestinations(sys);
  const record = loadRecord(sys);
  if (record?.removing) throw new Refusal(uninstallFirst(record));
  if (!record?.done) throw new Refusal("The helper is not installed completely. Run install.");
  refuse?.(record);
  if (record.pending) {
    talk.say(
      settingsWritten(record)
        ? "An earlier change was not finished. Its settings were already written, so they are applied now. If that change was an enrolment that succeeded, the new hub is in force."
        : "An earlier change was not finished. Going back to the version before it.",
    );
    const before = atRisk(record.done, record.pending);
    if (before) talk.say(`Services stored for these Linux users ${MAY_BE_GONE} ${before}.`);
    const since = atRisk(record.pending, record.done);
    if (since) talk.say(`Going back deletes any services stored since the unfinished change for these Linux users: ${since}.`);
    await restore(sys, talk, record);
  }
  prune(sys, record);
  return record;
}

export async function install(sys: Sys, talk: Talk, from: string): Promise<void> {
  requireMachine(sys);
  await locked(sys, () => installHelper(sys, talk, from));
}

async function installHelper(sys: Sys, talk: Talk, from: string): Promise<void> {
  requireSafeDestinations(sys);
  const earlier = loadRecord(sys);
  if (earlier?.removing) throw new Refusal(uninstallFirst(earlier));
  if (earlier?.done && !earlier.pending) {
    talk.say("The helper is already installed. Use update to change it.");
    return status(sys, talk);
  }
  if (earlier?.done) {
    const { done } = await working(sys, talk);
    talk.say(`The unfinished change is tidied up. The helper is on version ${done!.version}. To change it, use update.`);
    sayUnlinked(sys, talk, { ...earlier, done }, done!);
    return;
  }
  if (!earlier?.pending) requireUnused(sys, Boolean(earlier?.initialized));
  const record: Installed = earlier ?? { format: 1, groups: [] };
  const sum = await talk.ask(`Type the checksum of ${SUMS}, the 64 characters that \`sha256sum ${SUMS}\` prints:`);
  let publish: () => string;
  let deploy: Deploy;
  try {
    publish = stageVersion(sys, from, sum);
    deploy = await askSettings(sys, talk, sum.trim().toLowerCase().slice(0, 16));
    requireFreeGroups(sys, record, deploy);
    requireMembers(sys, [HELPER_USER, ...record.groups]);
    if (earlier?.initialized || earlier?.pending) {
      talk.say("Stored services are kept only for users given with exactly the same agents as before. All others are deleted.");
      sayKeptConnections(sys, talk, deploy);
    }
    await agreeToRestart(
      sys,
      talk,
      deploy.layout,
      deploy.wolves.map((w) => w.user),
    );
  } catch (error) {
    sys.remove(earlier ? join(WORK, "staging") : WORK);
    throw error;
  }
  record.pending = deploy;
  saveRecord(sys, record);
  publish();
  apply(sys, talk, record, deploy);
  const problem = await problemWith(sys, deploy);
  if (problem) throw new Refusal(`The helper is installed but not working: ${problem}. Your agents were not restarted. Fix that and run install again.`);
  await restart(
    sys,
    talk,
    deploy,
    deploy.wolves.map((w) => w.user),
  );
  finish(sys, talk, record, deploy);
}

const rollbackTo = (version: string) => `${LIB}/node ${LIB}/install.mjs rollback --to ${version}`;

const noConfirmation = (version: string) => `Version ${version} has no confirmation on the computer, so it is not put back. Nothing was changed.`;

function showVersions(sys: Sys, talk: Talk): void {
  requireMachine(sys);
  const record = loadRecord(sys);
  if (record?.removing) throw new Refusal(uninstallFirst(record));
  if (!record?.done) throw new Refusal("The helper is not installed completely. Run install.");
  const { version } = record.done;
  if (record.pending) talk.say(`A change was not finished. This only tidies it up: ${rollbackTo(version)}`);
  if (!record.previous) throw new Refusal(`Version ${version} is running. There is no earlier version to go back to. Nothing was changed.`);
  if (!confirms(sys, record.previous)) return talk.say(noConfirmation(record.previous));
  talk.say(`Version ${version} is running, and version ${record.previous} is kept. Nothing was changed.`);
  talk.say(`To go to the kept version: ${rollbackTo(record.previous)}`);
}

interface Change {
  from?: string;
  changeWolves?: boolean;
  rollback?: { to?: string };
}

const settingsWritten = ({ done, pending }: Installed) => JSON.stringify(pending) === JSON.stringify(done);

const afterTidy = (text: string, how: "finished" | "undone") =>
  text.replace("Nothing was changed", `The unfinished change was ${how}, and nothing else was changed`);

export async function update(sys: Sys, talk: Talk, options: Change): Promise<void> {
  requireMachine(sys);
  await locked(sys, () => updateHelper(sys, talk, options));
}

async function updateHelper(sys: Sys, talk: Talk, options: Change): Promise<void> {
  const to = options.rollback?.to;
  if (options.rollback && to === undefined) return showVersions(sys, talk);
  let tidied: "finished" | "undone" | undefined;
  const record = await working(sys, talk, (found) => {
    const { done, previous, pending } = found;
    if (pending) tidied = settingsWritten(found) ? "finished" : "undone";
    if (to !== undefined && to !== done!.version && to === previous && !confirms(sys, to)) throw new Refusal(noConfirmation(to));
  });
  if (!tidied) return updateFrom(sys, talk, record, options);
  const told = (line: string) => afterTidy(line, tidied!);
  try {
    await updateFrom(sys, { ...talk, say: (line) => talk.say(told(line)) }, record, options);
  } catch (error) {
    if (error instanceof Refusal) throw new Refusal(told(error.message));
    throw error;
  }
}

async function updateFrom(sys: Sys, talk: Talk, record: Installed, options: Change): Promise<void> {
  const to = options.rollback?.to;
  const done = record.done!;
  let next = done;
  let publish: (() => string) | undefined;
  if (to !== undefined) {
    if (to !== done.version && to !== record.previous) throw new Refusal(`Version ${printable(to)} is not kept. Run rollback alone to see which version is.`);
    next = { ...next, version: to };
  } else if (options.from) {
    const sum = await talk.ask(`Type the checksum of ${SUMS}, the 64 characters that \`sha256sum ${SUMS}\` prints:`);
    publish = stageVersion(sys, options.from, sum);
    next = { ...next, version: sum.trim().toLowerCase().slice(0, 16) };
  } else if (!options.changeWolves) {
    throw new Refusal("Say what to change: --from <folder> for a new version, or --change-wolves.");
  }
  if (options.changeWolves) {
    next = { ...next, wolves: await askWolves(sys, talk, done.layout) };
    requireFreeGroups(sys, record, next);
  }
  const lacking = publish && UNIT_FILES.some((unit) => [join(LIB, "versions", next.version), UNITS].some((dir) => !sys.stat(join(dir, unit))));
  if (JSON.stringify(next) === JSON.stringify(done) && !lacking) {
    sys.remove(join(WORK, "staging"));
    talk.say("That is what is running already. Nothing was changed.");
    sayUnlinked(sys, talk, record, done);
    return;
  }
  requireMembers(sys, [HELPER_USER, ...record.groups]);
  const added = next.wolves.map((w) => w.user).filter((user) => !done.wolves.some((w) => w.user === user));
  const risk = atRisk(done, next);
  if (risk) {
    talk.say(
      `The change deletes any services stored for these Linux users. They are not brought back if the change fails or is undone, and must be set up again: ${risk}.`,
    );
  }
  if (added.length || risk) await agreeToRestart(sys, talk, done.layout, added);
  publish?.();
  await change(sys, talk, record, next);
}

function sayKey(sys: Sys, talk: Talk, deploy: Deploy): void {
  const ran = asUser(sys, HELPER_USER, [join(LIB, "node"), join(LIB, "helper.mjs"), "fingerprint"]);
  const found = ran.stdout.trim();
  const read = ran.status === 0 && /^[0-9a-f]{4}(-[0-9a-f]{4}){7}$/.test(found);
  const users = deploy.wolves.map((w) => w.user).join(", ");
  talk.say(`The helper's key fingerprint${read ? `: ${found}` : " could not be read"}. Linux users it serves: ${users}.`);
}

function sayHub(sys: Sys, talk: Talk): void {
  const refused = sys.stat(join(STATE, HUB_REFUSED));
  if (!refused && !sys.stat(join(STATE, HUB_BEHIND))) return;
  talk.say(
    refused
      ? "The hub refuses this helper. Run enrol with a new code."
      : "The hub may have been behind this computer. If it was restored from an older copy, check that the console lists every connection.",
  );
  const found = connections(sys);
  if (found && !found.length) return;
  talk.say(`Keys are still held here${found ? `: ${found.join(", ")}` : ", and cannot be listed"}.`);
  talk.say(`To remove one, run ${LIB}/confirm disconnect <linux user> <service>, then revoke the key at the service.`);
}

export async function status(sys: Sys, talk: Talk): Promise<void> {
  requireMachine(sys);
  const record = loadRecord(sys);
  const deploy = record?.done ?? record?.pending;
  if (!record || !deploy) {
    talk.say("The helper is not installed.");
    return;
  }
  if (record.removing) talk.say(uninstallFirst(record));
  else if (record.pending)
    talk.say(record.done ? `A change was not finished. To tidy it up: ${rollbackTo(record.done.version)}` : "The install was not finished. Run install again.");
  talk.say(`Version ${deploy.version}${record.previous ? `, earlier version ${record.previous} kept` : ""}.`);
  sayKey(sys, talk, deploy);
  const problem = await problemWith(sys, deploy);
  if (record.done && !record.removing && problem === unreachable(deploy.address)) talk.say(deadAddress(problem));
  else talk.say(problem ? `Not working: ${problem}. Look at \`journalctl -u wolfpack-helper\`.` : "Working.");
  const channel = rootChannelProblem(sys, deploy);
  if (channel && channel !== problem) talk.say(`Nothing can be confirmed: ${channel}.`);
  sayUnlinked(sys, talk, record, deploy);
  sayHub(sys, talk);
  for (const name of [HELPER_USER, ...record.groups]) {
    const found = strangers(sys, name);
    if (found) talk.say(`Warning: ${found} ${REMOVE_STRANGERS}`);
  }
  sayAccess(sys, talk, deploy);
  sayLimits(sys, talk, deploy);
  saySettings(talk);
}
function enrolled(stdout: string) {
  try {
    return EnrolAnswerSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1)!));
  } catch {
    return { error: "it gave no answer" };
  }
}

const Connections = z.object({
  users: z.array(z.object({ user: z.string(), wolves: z.array(z.string()).optional(), services: z.array(z.object({ service: z.string() })) })),
});

function connections(sys: Sys, next?: Deploy): string[] | undefined {
  try {
    const { users } = Connections.parse(JSON.parse(sys.read(join(STATE, "state.json")).toString("utf8")));
    const stays = ({ user, wolves }: (typeof users)[number]) => {
      const given = next?.wolves.find((w) => w.user === user);
      return !next || (given !== undefined && (!wolves || sameList([...wolves].sort(), [...given.wolfIds].sort())));
    };
    return users.filter(stays).flatMap(({ user, services }) => services.map(({ service }) => `${printable(service)} for ${printable(user)}`));
  } catch {
    return undefined;
  }
}

const fingerprintOf = (pem: string) =>
  createHash("sha256")
    .update(createPublicKey(pem).export({ type: "spki", format: "der" }))
    .digest("hex");

function sayKeptConnections(sys: Sys, talk: Talk, next: Deploy): void {
  if (!sys.stat(join(STATE, "state.json"))) return;
  const found = connections(sys, next);
  if (found && !found.length) return;
  talk.say(
    found
      ? `Connections kept on this computer: ${found.join(", ")}. The hub given here will see them.`
      : "This computer has kept connections that cannot be listed. The hub given here will see them.",
  );
}

async function agreeToNewHub(sys: Sys, talk: Talk): Promise<void> {
  const found = connections(sys);
  if (found && !found.length) return;
  talk.say(
    found
      ? `This is another hub than the one the helper has now. The new hub will see these connections: ${found.join(", ")}.`
      : "This is another hub than the one the helper has now. It will see the connections stored here, which cannot be listed.",
  );
  if ((await talk.ask("Type yes to enrol with it:")).trim() !== "yes") throw new Refusal("Nothing was changed.");
}

function startAgain(sys: Sys, record: Installed): string {
  if (sys.run("systemctl", ["restart", "wolfpack-helper.service"]).status !== 0)
    return ` The helper did not start again. To start it, run: ${rollbackTo(record.done!.version)}`;
  delete record.pending;
  saveRecord(sys, record);
  return "";
}

/** Connects the helper to a hub. The three answers reach the helper on standard input: never an argument, the environment or a log. */
export async function enrol(sys: Sys, talk: Talk): Promise<void> {
  requireMachine(sys);
  await locked(sys, () => enrolHelper(sys, talk));
}

async function enrolHelper(sys: Sys, talk: Talk): Promise<void> {
  const record = await working(sys, talk);
  const ask = async (question: string) => (await talk.ask(question)).trim();
  const url = await ask("The hub's address (https://...):");
  const fingerprint = (await ask("The fingerprint of the hub's key, as the hub shows it:")).toLowerCase().replace(/^sha256:|[\s:]/g, "");
  const code = await ask("The one-time code from the hub:");
  if (fingerprint !== fingerprintOf(record.done!.hubKey)) await agreeToNewHub(sys, talk);
  record.pending = record.done!;
  saveRecord(sys, record);
  let answer: ReturnType<typeof enrolled>;
  try {
    must(sys, "systemctl", ["stop", SOCKET_UNIT], `${SOCKET_UNIT} could not be stopped. Nothing was changed.`);
    must(sys, "systemctl", ["stop", "wolfpack-helper.service"], "The helper could not be stopped. Nothing was changed.");
    const command = [join(LIB, "node"), join(LIB, "helper.mjs"), "enrol"];
    answer = enrolled(asUser(sys, HELPER_USER, command, 90, false, JSON.stringify({ url, fingerprint, code })).stdout);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    throw new Refusal(`${error.message}${startAgain(sys, record)}`);
  }
  if ("error" in answer) throw new Refusal(`The helper was not enrolled: ${printable(answer.error)}.${startAgain(sys, record)}`);
  record.initialized = answer.helperId;
  record.done = { ...record.done!, hubKey: answer.hubKey };
  record.pending = record.done;
  saveRecord(sys, record);
  let problem: string | undefined;
  try {
    apply(sys, talk, record, record.done);
    problem = await problemWith(sys, record.done);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    problem = error.message;
  }
  if (problem) throw new Refusal(`The enrolment is recorded, but the helper is not working: ${problem}. To finish it, run: ${rollbackTo(record.done.version)}`);
  delete record.pending;
  saveRecord(sys, record);
  talk.say("The helper is enrolled with the hub.");
  talk.say(`The helper's key fingerprint, which the hub asks you to compare: ${printable(answer.helperKeyFingerprint)}`);
  for (const { user, service } of answer.held) talk.say(`Still connected on this computer: ${printable(service)} for ${printable(user)}.`);
}

export { uninstall } from "./uninstall.js";
