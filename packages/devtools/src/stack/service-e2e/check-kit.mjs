import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { seal, signInSealContext } from "../../../../client/dist/runtime/index.js";
import { eventually } from "./stack.mjs";

export const need = (ok, what) => {
  if (!ok) throw new Error(what);
};
export const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);
export const changeId = () => `ch-${randomUUID()}`;

export const forms = (value) => ({
  plain: value,
  base64: Buffer.from(value).toString("base64"),
  base64url: Buffer.from(value).toString("base64url"),
  bearer: Buffer.from(`Bearer ${value}`).toString("base64"),
  hex: Buffer.from(value).toString("hex"),
});

export function scan(dir, text) {
  const needle = Buffer.from(text);
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .filter((f) => {
      try {
        return fs.readFileSync(f).includes(needle);
      } catch (e) {
        if (e.code === "ENOENT") return false;
        throw e;
      }
    });
}

export function stepper(results, reset) {
  return async (name, title, run) => {
    try {
      results.push({ name, ok: true, evidence: await run() });
    } catch (e) {
      results.push({ name, ok: false, evidence: e.message.slice(0, 600) });
    } finally {
      await reset();
    }
    console.log(`${results.at(-1).ok ? "PASS" : "FAIL"} ${name}. ${title}: ${results.at(-1).evidence}`);
  };
}

export const turns = (s) => {
  const ask = async (wolf, input) => {
    const home = `${wolf}/home`;
    const replies = async () => (await s.thread(home)).messages.filter((m) => m.role === "assistant" && m.text);
    const before = (await replies()).length;
    await s.wolfd("POST", `/v1/threads/${encodeURIComponent(home)}/submit`, { input, whenBusy: "reject" });
    return eventually(async () => {
      const all = await replies();
      return all.length > before && !(await s.thread(home)).busy && all.at(-1).text;
    }, `${wolf} finishes its turn`);
  };
  return Object.assign((wolf, steps) => ask(wolf, `!calls ${JSON.stringify(steps)}`), { ask });
};

export function wolfConnection(s, { wolf, id, url, privateOrigin }) {
  const base = `/v1/wolves/${wolf}/connections`;
  const detail = () => s.api("GET", `${base}/${id}`);
  const listed = async () => (await s.api("GET", base)).connections.find((c) => c.id === id);

  const offered = (attemptId) =>
    eventually(async () => {
      const c = await listed();
      need(!c.failure || c.signInPending, `the start failed: ${JSON.stringify(c.failure)}`);
      return c.signIn?.attemptId === attemptId && c.signIn;
    }, "the wolf offers a sign-in address");

  async function paste(offer, address) {
    const { wolfKey } = await s.api("GET", base);
    const change = changeId();
    const bound = { wolf, changeId: change, attemptId: offer.attemptId, connectionId: id, url, ...(privateOrigin ? { privateOrigin } : {}) };
    const sealed = await seal(wolfKey.publicKey, { ...signInSealContext(bound), key: address, issuedAt: Date.now() });
    await s.api("POST", `${base}/${id}/sign-in/finish`, { attemptId: offer.attemptId, changeId: change, fingerprint: wolfKey.fingerprint, sealed });
    const held = scan(`${s.dir}/hub`, sealed).length > 0;
    const after = await eventually(async () => {
      const c = await listed();
      return !c.signInPending && c;
    }, "the wolf answers the pasted address");
    return { ...after, held, sealed };
  }

  return { base, detail, listed, offered, paste };
}
