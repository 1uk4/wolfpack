import thread from "../src/systems/thread";
import messages from "../src/systems/messages";
import work from "../src/systems/work";
import needsYou from "../src/systems/needs-you";
import graph from "../src/systems/graph";
import pack from "../src/systems/pack";
import updates from "../src/systems/updates";
import workspace from "../src/systems/workspace";
import workspaces from "../src/systems/workspaces";
import knowledge from "../src/systems/knowledge";
import memory from "../src/systems/memory";
import activity from "../src/systems/activity";
import usage from "../src/systems/usage";
import loops from "../src/systems/loops";
import settings from "../src/systems/settings";
import type { SystemManifest } from "../src/shared/manifest";

/** Nav order. */
export const systems: readonly SystemManifest[] = [
  thread,
  messages,
  needsYou,
  work,
  graph,
  pack,
  updates,
  workspace,
  workspaces,
  loops,
  knowledge,
  memory,
  activity,
  usage,
  settings,
];
