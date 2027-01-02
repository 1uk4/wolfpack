import { createHash, createPublicKey } from "node:crypto";
import { IdSchema, MAX_WOLVES, UserSchema } from "../statement.js";
import { HELPER_USER } from "./layout.js";
import { groupOf, passwd } from "./machine.js";
import type { Deploy } from "./record.js";
import { Refusal, type Sys, type Talk } from "./sys.js";

const answer = async (talk: Talk, question: string) => (await talk.ask(question)).trim();
const names = (text: string) => text.split(/[ ,]+/).filter(Boolean);

export async function askWolves(sys: Sys, talk: Talk, layout: Deploy["layout"]): Promise<Deploy["wolves"]> {
  const users = names(await answer(talk, "Linux users your agents run as (comma separated):"));
  if (!users.length || new Set(users).size !== users.length) throw new Refusal("Name each agent user once. Nothing was changed.");
  const wolves: Deploy["wolves"] = [];
  for (const user of users) {
    if (!UserSchema.safeParse(user).success || user === HELPER_USER) throw new Refusal(`${user} cannot be an agent user. Nothing was changed.`);
    if (!UserSchema.safeParse(groupOf(user)).success) {
      const longest = 32 - groupOf("").length;
      throw new Refusal(
        `${user} is too long: an agent user can have at most ${longest} characters, because its group is ${groupOf(user)}. Nothing was changed.`,
      );
    }
    const account = passwd(sys, user);
    if (!account) throw new Refusal(`The user ${user} does not exist. Create it first, or check the spelling. Nothing was changed.`);
    if (layout === "server" && !user.startsWith("wolf-")) {
      throw new Refusal(`In a server install agent users are named wolf-<name>, and ${user} is not. Nothing was changed.`);
    }
    const usual = user.replace(/^wolf-/, "");
    const wolfIds = names((await answer(talk, `Agent names on ${user} (comma separated) [${usual}]:`)) || usual).sort();
    if (!wolfIds.every((id) => IdSchema.safeParse(id).success)) throw new Refusal("An agent name has characters that are not allowed. Nothing was changed.");
    if (wolfIds.length > MAX_WOLVES) throw new Refusal(`One user can have at most ${MAX_WOLVES} agents. Nothing was changed.`);
    wolves.push({ user, wolfIds });
  }
  const all = wolves.flatMap((w) => w.wolfIds);
  if (new Set(all).size !== all.length) throw new Refusal("An agent name is used twice. Nothing was changed.");
  return wolves;
}

async function askHubKey(sys: Sys, talk: Talk): Promise<string> {
  const path = await answer(talk, "Path of the hub's public key file:");
  let pem: string;
  let actual: string;
  try {
    pem = sys.read(path).toString("utf8");
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== "ed25519") throw new Error();
    pem = key.export({ type: "spki", format: "pem" }).toString();
    actual = createHash("sha256")
      .update(key.export({ type: "spki", format: "der" }))
      .digest("hex");
  } catch {
    throw new Refusal(`${path || "That file"} is not the hub's public key. Nothing was changed.`);
  }
  const typed = (
    await answer(
      talk,
      "Type the fingerprint of the hub's public key, from whoever made the key pair, not read from where the key file is (see the install guide):",
    )
  )
    .toLowerCase()
    .replace(/^sha256:|[\s:]/g, "");
  if (typed !== actual)
    throw new Refusal(
      "The fingerprint does not belong to that key file. Nothing was changed. Get it from whoever made the key pair; the install guide says how.",
    );
  return pem;
}

export async function askSettings(sys: Sys, talk: Talk, version: string): Promise<Deploy> {
  const layout = (await answer(talk, "Kind of install, server or user:")).toLowerCase();
  if (layout !== "server" && layout !== "user") throw new Refusal("Answer server or user. Nothing was changed.");
  const hostId = await answer(talk, "A name for this computer, as the hub will know it:");
  if (!IdSchema.safeParse(hostId).success) throw new Refusal("That name has characters that are not allowed. Nothing was changed.");
  const wolves = await askWolves(sys, talk, layout);
  const hubKey = await askHubKey(sys, talk);
  const where = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(await answer(talk, "Address to test the connection with (host:port), for example a service you will use:"));
  if (!where) throw new Refusal("Give the address as host:port. Nothing was changed.");
  return { layout, version, hostId, hubKey, wolves, address: { host: where[1]!, port: Number(where[2]) } };
}
