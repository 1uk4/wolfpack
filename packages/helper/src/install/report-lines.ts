import { join } from "node:path";
import { adminWarnings } from "../admin-warning.js";
import { ETC } from "./layout.js";
import { accessOf, passwd, reaches, socketState } from "./machine.js";
import type { Deploy } from "./record.js";
import type { Sys, Talk } from "./sys.js";

export function sayAdmins(sys: Sys, talk: Talk, deploy: Deploy): void {
  const users = deploy.wolves.map((w) => w.user);
  for (const line of adminWarnings(sys, users)) talk.say(line);
}

export function sayLimits(sys: Sys, talk: Talk, deploy: Deploy): void {
  sayAdmins(sys, talk, deploy);
  talk.say("No wider access to connections in the helper without confirmation on the computer.");
  talk.say("This only protects when the wolf's account has no administrator rights.");
  talk.say("Not covered: an owner login, an owner sign-in or a browser on the wolf's account.");
  talk.say("Also not covered: a hub or console on this computer that does not run as the hubd service. Do not run one here.");
}

export function sayAccess(sys: Sys, talk: Talk, deploy: Deploy): void {
  const deadline = sys.now() + 20_000;
  for (const { user } of deploy.wolves) {
    if (!passwd(sys, user)) {
      talk.say(`The user ${user} no longer exists. Take it off the list with update --change-wolves.`);
      continue;
    }
    if (socketState(sys, user) === "missing") {
      talk.say(`Warning: ${user} has no socket from the helper. Look at \`journalctl -u wolfpack-helper\`.`);
    } else if (sys.now() >= deadline || !reaches(sys, user)) {
      talk.say(`Warning: ${user} could not reach the helper from its own account (the test failed, took too long or was not run). Run status again.`);
    }
    const access = accessOf(sys, deploy.layout, user);
    if (access === "missing") talk.say(`${user} has not picked up its access yet. Restart this computer.`);
    if (access === "not running") talk.say(`No agent of ${user} is running, so its access could not be confirmed. It gets it when it starts.`);
  }
}

export function sayKeptGroups(talk: Talk, groups: string[]): void {
  if (!groups.length) return;
  talk.say(
    `These groups stay, empty: ${groups.join(", ")}. A program that is still running may carry one, so its number must not be given to a new group. Until this computer restarts, such a program may also keep access to its old connection, which the helper no longer serves. After a restart you may delete them with groupdel.`,
  );
}

export function saySettings(talk: Talk): void {
  talk.say(`Settings are in ${join(ETC, "config.json")}.`);
}
