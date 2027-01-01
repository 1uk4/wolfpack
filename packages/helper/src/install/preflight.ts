import { dirname, join } from "node:path";
import { CONFIRM_SOCKET, DROP_IN, ETC, HELPER_USER, LIB, STATE, UNIT_FILES, UNITS, WORK } from "./layout.js";
import { group, groupOf, passwd, restartTargets } from "./machine.js";
import type { Deploy, Installed } from "./record.js";
import { Refusal, type Sys, type Talk } from "./sys.js";

export function requireMachine(sys: Sys): void {
  if (sys.platform !== "linux") throw new Refusal("The helper only works on Linux. Nothing was changed.");
  if (sys.uid !== 0) throw new Refusal("Run this as root. Nothing was changed.");
  const version = Number(/^systemd (\d+)/.exec(sys.run("systemctl", ["--version"]).stdout)?.[1] ?? 0);
  if (!sys.stat("/run/systemd/system") || version < 247) throw new Refusal("This computer needs systemd 247 or newer. Nothing was changed.");
  if (sys.arch !== "x64" && sys.arch !== "arm64") throw new Refusal("This kind of processor is not supported. Nothing was changed.");
}

export function requireSafeDestinations(sys: Sys): void {
  for (const destination of [LIB, ETC, STATE, WORK, join(UNITS, UNIT_FILES[0]!), CONFIRM_SOCKET]) {
    for (let folder = dirname(destination); folder !== dirname(folder); folder = dirname(folder)) {
      const s = sys.stat(folder);
      if (s?.kind === "link") {
        throw new Refusal(
          `${folder} is a link, and nothing is installed under a linked folder. Nothing was changed. The installer needs a plain folder there that only root can write.`,
        );
      }
      if (s && (s.kind !== "dir" || s.uid !== 0 || (s.mode & 0o022) !== 0)) {
        throw new Refusal(
          `${folder} can be changed by someone other than root, so nothing is installed under it. Nothing was changed. If it is a plain folder, fix it with: chown root:root ${folder} && chmod 755 ${folder} , then run this again.`,
        );
      }
    }
  }
}

export function requireUnused(sys: Sys, keptState: boolean): void {
  const paths = [LIB, ETC, DROP_IN, ...UNIT_FILES.map((unit) => join(UNITS, unit)), ...(keptState ? [] : [STATE])];
  const user = !keptState && (passwd(sys, HELPER_USER) || group(sys, HELPER_USER));
  const found = paths.find((path) => sys.stat(path)) ?? (user ? HELPER_USER : undefined);
  if (found) throw new Refusal(`${found} already exists and was not made by this installer. Nothing was changed. Remove it first.`);
}

export function requireFreeGroups(sys: Sys, record: Installed, deploy: Deploy): void {
  const taken = deploy.wolves.map((w) => groupOf(w.user)).find((name) => !record.groups.includes(name) && group(sys, name));
  if (taken) throw new Refusal(`The group ${taken} already exists and was not made by this installer. Nothing was changed. Remove it first.`);
}

export async function agreeToRestart(sys: Sys, talk: Talk, layout: Deploy["layout"], users: string[], unfinished?: string): Promise<void> {
  if (users.length) {
    talk.say(unfinished ? "Before going on, please read:" : "Before anything is changed, please read:");
    const targets = restartTargets(sys, layout, users).join(", ");
    talk.say(
      layout === "server"
        ? `These agent services are restarted, so your agents stop what they are doing: ${targets}`
        : `These are restarted, which stops EVERYTHING the users ${users.join(", ")} are running, not only their agents: ${targets}`,
    );
  }
  if ((await talk.ask("Type yes to continue:")).trim().toLowerCase() !== "yes") throw new Refusal(unfinished ?? "Stopped. Nothing was changed.");
}
