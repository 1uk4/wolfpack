import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { seal, signInSealContext } from "../../../../client/dist/runtime/index.js";
import { eventually, SERVICE_ORIGIN, sleep, startStack } from "./stack.mjs";

const need = (ok, what) => {
  if (!ok) throw new Error(what);
};
const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);

export async function checkSignIn({ keep = false } = {}) {
  const s = await startStack({ keys: [], service: fileURLToPath(new URL("./fake-sign-in.mjs", import.meta.url)) });
  const results = [];
  const W1 = "/v1/wolves/w1/connections";
  const id = "cn-shop";
  const url = `${SERVICE_ORIGIN}/mcp`;
  const tokenFile = `${s.dir}/wolves/w1/den/connections/tokens/${id}.json`;
  const tokens = () => JSON.parse(fs.readFileSync(tokenFile, "utf8")).tokens;
  const log = (method) => s.requests().filter((r) => r.method === method);
  const calls = () => log("tools/call");
  const detail = () => s.api("GET", `${W1}/${id}`);
  const listed = async () => (await s.api("GET", W1)).connections.find((c) => c.id === id);
  const statuses = async () => (await detail()).tools.map((t) => `${t.name}=${t.status}`).join(" ");
  const changeId = () => `ch-${randomUUID()}`;
  const hubHolds = (text) => scan(`${s.dir}/hub`, text).length > 0;

  async function turn(wolf, steps) {
    const home = `${wolf}/home`;
    const replies = async () => (await s.thread(home)).messages.filter((m) => m.role === "assistant" && m.text);
    const before = (await replies()).length;
    await s.wolfd("POST", `/v1/threads/${encodeURIComponent(home)}/submit`, { input: `!calls ${JSON.stringify(steps)}`, whenBusy: "reject" });
    return eventually(async () => {
      const all = await replies();
      return all.length > before && !(await s.thread(home)).busy && all.at(-1).text;
    }, `${wolf} finishes its turn`);
  }
  const call = async (tool, wolf = "w1") => {
    const text = await turn(wolf, [
      ["service_tools", { service: id, tool }],
      ["service_call", { service: id, tool, args: {} }],
    ]);
    return (text.split("[step 2] ")[1] ?? "").trim();
  };
  const works = async () => {
    const before = calls().length;
    const said = await call("read_total");
    need(said.includes("4271"), `expected 4271, got: ${said.slice(0, 300)}`);
    need(calls().length === before + 1 && calls().at(-1).ok, "the service did not take exactly one call");
  };
  const refused = async (tool, why, wolf = "w1") => {
    const before = calls().length;
    const said = await call(tool, wolf);
    need(why.test(said), `expected a refusal matching ${why}, got: ${said.slice(0, 200)}`);
    need(calls().length === before, "a refused call reached the service");
    return said.split("\n")[0];
  };
  const allow = async () => {
    const tool = (await detail()).tools.find((t) => t.name === "read_total");
    await s.api("PUT", `${W1}/${id}/rules`, { rules: [{ tool: tool.name, mode: "allow", hash: tool.hash }] });
  };

  async function offered(attemptId) {
    return eventually(async () => {
      const c = await listed();
      need(!c.failure || c.signInPending, `the start failed: ${JSON.stringify(c.failure)}`);
      return c.signIn?.attemptId === attemptId && c.signIn;
    }, "the wolf offers a sign-in address");
  }
  async function start() {
    const attempt = changeId();
    await s.api("POST", `${W1}/${id}/sign-in`, { changeId: attempt, privateOrigin: SERVICE_ORIGIN });
    return offered(attempt);
  }
  const browse = async (offer) => (await s.service({ browse: offer.authorizeUrl })).location;
  async function paste(offer, address) {
    const { wolfKey } = await s.api("GET", W1);
    const change = changeId();
    const bound = { wolf: "w1", changeId: change, attemptId: offer.attemptId, connectionId: id, url, privateOrigin: SERVICE_ORIGIN };
    const sealed = await seal(wolfKey.publicKey, { ...signInSealContext(bound), key: address, issuedAt: Date.now() });
    await s.api("POST", `${W1}/${id}/sign-in/finish`, { attemptId: offer.attemptId, changeId: change, fingerprint: wolfKey.fingerprint, sealed });
    const held = hubHolds(sealed);
    const after = await eventually(async () => {
      const c = await listed();
      return !c.signInPending && c;
    }, "the wolf answers the pasted address");
    return { ...after, held, sealed };
  }
  async function signIn() {
    const offer = await start();
    const after = await paste(offer, await browse(offer));
    need(after.state === "connected" && !after.failure, `sign-in ended ${after.state} ${JSON.stringify(after.failure)}`);
  }
  async function signOut() {
    await s.api("POST", `${W1}/${id}/sign-out`);
    return eventually(async () => {
      const c = await listed();
      return !c.signOutPending && c;
    }, "the wolf answers the sign-out");
  }

  async function step(name, title, run) {
    try {
      results.push({ name, ok: true, evidence: await run() });
    } catch (e) {
      results.push({ name, ok: false, evidence: e.message.slice(0, 600) });
    } finally {
      await s.service({ life: 3600, refuseAccess: false, refuseRefresh: false, refuseCalls: false, failRevoke: false, deny: false });
    }
    console.log(`${results.at(-1).ok ? "PASS" : "FAIL"} ${name}. ${title}: ${results.at(-1).evidence}`);
  }

  const held = async () => {
    const secrets = await s.service({ read: true });
    const found = [];
    for (const [kind, values] of Object.entries(secrets))
      for (const value of values)
        for (const [form, text] of Object.entries(forms(value)))
          for (const file of scan(s.dir, text)) found.push({ kind, form, file: path.relative(s.dir, file), value });
    return { secrets, found };
  };
  let beforeSignOut;
  let first;

  try {
    await step("a", "connect: offer, sealed address, tools all off, token file 600", async () => {
      await eventually(async () => (await s.api("GET", W1)).wolfKey, "the wolf registers its public key");
      const attempt = changeId();
      await s.api("POST", W1, { id, service: "other", name: "Fake shop", url, auth: "oauth", privateOrigin: SERVICE_ORIGIN, changeId: attempt });
      const offer = await offered(attempt);
      need(offer.issuer === SERVICE_ORIGIN && offer.tokenOrigin === SERVICE_ORIGIN, `issuer ${offer.issuer}, tokenOrigin ${offer.tokenOrigin}`);
      first = { offer, address: await browse(offer) };
      first.wrong = await paste(offer, first.address.replace(":47814", ":47815"));
      const after = await paste(offer, first.address);
      need(after.state === "connected", `state ${after.state} ${JSON.stringify(after.failure)}`);
      need(after.held && !hubHolds(after.sealed), "the sealed address was not held by the hub and then removed");
      await eventually(async () => (await detail()).tools.length === 2, "the tools are listed");
      need(
        (await detail()).tools.every((t) => t.status === "off"),
        await statuses(),
      );
      const mode = (fs.statSync(tokenFile).mode & 0o777).toString(8);
      need(mode === "600", `token file mode ${mode}`);
      return `issuer and tokenOrigin ${SERVICE_ORIGIN}; connected; 2 tools off; sealed address left the hub; token file 0${mode}`;
    });
    await step("b", "an allowed tool works, an off tool is refused", async () => {
      await allow();
      await works();
      const said = await refused("delete_project", /not switched on/);
      return `4271 returned with the signed-in token; ${said}`;
    });
    await step("c", "wrong address keeps the attempt; wrong state, used and old addresses are refused", async () => {
      need(
        first.wrong.failure?.reason === "wrong_address" && first.wrong.signIn?.attemptId === first.offer.attemptId,
        `wrong address: ${JSON.stringify(first.wrong.failure)}`,
      );
      const exchanges = () => log("oauth/token").length;
      const before = exchanges();
      const again = await paste(first.offer, first.address).then(
        () => "accepted",
        (e) => e.message.match(/: (\d{3}) /)?.[1],
      );
      need(again === "409", `the used address on its finished attempt: ${again}`);
      const next = await start();
      const old = await paste(next, first.address);
      need(old.failure?.reason === "stale_sign_in" && !old.signIn, `old address (another state): ${JSON.stringify(old.failure)}`);
      need(exchanges() === before, "a refused address reached the token endpoint");
      await works();
      return "wrong_address kept the attempt, which then finished; used address 409; an address with another state gives stale_sign_in and ends that attempt; no token request";
    });
    await step("d", "renewal after expiry, refresh token rotated", async () => {
      await s.service({ life: 4 });
      await signIn();
      const old = tokens();
      await s.service({ life: 3600 });
      await sleep(5000);
      await works();
      const now = tokens();
      const grant = log("oauth/token").at(-1);
      need(grant.grant === "refresh_token" && grant.ok && grant.spent === hash(old.refreshToken), `last grant ${JSON.stringify(grant)}`);
      need(
        now.accessToken !== old.accessToken && now.refreshToken !== old.refreshToken && grant.issued === hash(now.refreshToken),
        "the tokens were not replaced",
      );
      need(calls().at(-1).token === hash(now.accessToken), "the call did not use the renewed token");
      return `refresh ${grant.spent} spent, ${grant.issued} stored; the call used the renewed access token`;
    });
    await step("e", "wolfd restart keeps the sign-in; during an attempt it ends it", async () => {
      await s.restartWolfd("w1");
      await works();
      const offer = await start();
      const address = await browse(offer);
      await s.restartWolfd("w1");
      const before = log("oauth/token").length;
      const after = await paste(offer, address);
      need(after.failure?.reason === "stale_sign_in" && !after.signIn && after.state === "connected", `${after.state} ${JSON.stringify(after.failure)}`);
      need(log("oauth/token").length === before, "the dead attempt's code was exchanged");
      await works();
      return "call works after restart; the open attempt answers stale_sign_in, no token request, old sign-in works";
    });
    await step("f", "access refused: needs_sign_in; signing in again restores it and keeps rules", async () => {
      const before = await statuses();
      await s.service({ refuseAccess: true, refuseRefresh: true });
      const said = await call("read_total");
      const after = await eventually(async () => {
        const c = await listed();
        return c.state === "needs_sign_in" && c;
      }, "the hub shows needs_sign_in");
      await s.service({ refuseAccess: false, refuseRefresh: false });
      await signIn();
      need((await statuses()) === before, `rules were ${before}, now ${await statuses()}`);
      await works();
      return `wolf told "${said.split("\n")[0].slice(0, 100)}"; ${after.state}; after sign-in ${before}; call works`;
    });
    await step("g", "a failed new sign-in leaves the old one working", async () => {
      const before = tokens().accessToken;
      await s.service({ deny: true });
      const offer = await start();
      const after = await paste(offer, await browse(offer));
      need(after.failure?.reason === "sign_in_refused" && after.state === "connected", `${after.state} ${JSON.stringify(after.failure)}`);
      need(tokens().accessToken === before, "the stored token changed");
      await works();
      return `sign_in_refused, still ${after.state}, same token, call works`;
    });
    await step("h", "a second wolf has no access", async () => {
      const list = await turn("w2", [["service_tools", {}]]);
      need(/No service is connected/.test(list), list.slice(0, 200));
      const said = await refused("read_total", /No service with that id/, "w2");
      need(!fs.existsSync(`${s.dir}/wolves/w2/den/connections/tokens/${id}.json`), "w2 has a token file");
      return said;
    });
    await step("i", "a hub restart keeps the connection and its rules", async () => {
      const snapshot = async () => `${(await listed()).state} ${await statuses()}`;
      const before = await snapshot();
      await s.stopHub();
      await s.startHub();
      need((await snapshot()) === before, `before ${before}, after ${await snapshot()}`);
      await works();
      return `${before}; call works`;
    });
    await step("ask", "ask first on a service connected by sign-in: one call once approved, none after sign-out, one attempt on a 401", async () => {
      const thread = "w1/home";
      const askFirst = async () => {
        const tool = (await detail()).tools.find((t) => t.name === "read_total");
        await s.api("PUT", `${W1}/${id}/rules`, { rules: [{ tool: tool.name, mode: "ask", hash: tool.hash }] });
      };
      const file = async () => {
        const said = await call("read_total");
        const ask = /Waiting for the owner \((ask-[\w-]+),/.exec(said)?.[1];
        need(ask, `not filed: ${said.slice(0, 300)}`);
        return ask;
      };
      const approve = (ask) => s.api("POST", `/v1/work/requests/${ask}/approve`, {});
      const state = async (ask) => (await s.api("GET", `/v1/work/requests/${ask}`)).request.ask.state;
      const told = async (ask) => {
        const text = await eventually(
          async () => (await s.thread(thread)).messages.find((m) => m.role === "user" && m.text.includes(`[tool-ask:${ask}]`))?.text,
          `the thread is told about ${ask}`,
        );
        await s.idle(thread);
        return text;
      };
      const settled = async (before, n) => {
        await sleep(11_000);
        need(calls().length === before + n, `expected ${n} tools/call, the service got ${calls().length - before}`);
      };

      await askFirst();
      let before = calls().length;
      let ask = await file();
      await settled(before, 0);
      await approve(ask);
      let text = await told(ask);
      await settled(before, 1);
      need(text.includes("4271") && (await state(ask)) === "done", `approve: ${await state(ask)} ${text.slice(0, 300)}`);

      before = calls().length;
      ask = await file();
      await s.service({ refuseCalls: true });
      await approve(ask);
      text = await told(ask);
      await settled(before, 1);
      await s.service({ refuseCalls: false });
      need(/it was not done: the service rejected the key and did not run the call/.test(text), `401: ${text.slice(0, 300)}`);
      need((await state(ask)) === "not_sent", `401: the hub says ${await state(ask)}`);

      before = calls().length;
      ask = await file();
      await s.signalWolfd("w1", "SIGSTOP");
      try {
        await approve(ask);
        await s.api("POST", `${W1}/${id}/sign-out`);
      } finally {
        await s.signalWolfd("w1", "SIGCONT");
      }
      text = await told(ask);
      await settled(before, 0);
      need(/Signed out/.test(text) && (await state(ask)) === "void", `sign-out, approved: ${await state(ask)} ${text.slice(0, 300)}`);

      await signIn();
      await askFirst();
      ask = await file();
      await signOut();
      const refusal = await approve(ask).then(
        () => "approved",
        (e) => e.message,
      );
      need(/409/.test(refusal), `sign-out, waiting: approve answered ${refusal}`);
      text = await told(ask);
      await settled(before, 0);
      need(/Signed out/.test(text) && (await state(ask)) === "void", `sign-out, waiting: ${await state(ask)} ${text.slice(0, 300)}`);

      await signIn();
      await allow();
      await works();
      return "approve: 1 tools/call; 401: 1 attempt, not_sent; sign-out with an approved and with a waiting ask: 0 tools/call, both void";
    });
    await step("j", "sign-out revokes and deletes; a failed revocation gives revoke_failed", async () => {
      beforeSignOut = await held();
      const revokedAll = (was, from, ok) =>
        [was.accessToken, was.refreshToken].every((t) =>
          log("oauth/revoke")
            .slice(from)
            .some((r) => r.token === hash(t) && r.ok === ok),
        );
      let was = tokens();
      let from = log("oauth/revoke").length;
      const out = await signOut();
      need(out.state === "off" && !out.failure, `${out.state} ${JSON.stringify(out.failure)}`);
      need(!fs.existsSync(tokenFile), "token file still there");
      need(revokedAll(was, from, true), "the service did not get both revocations");
      const said = await refused("read_total", /./);
      need(!said.includes("4271"), said);
      await signIn();
      await allow();
      await works();
      was = tokens();
      from = log("oauth/revoke").length;
      await s.service({ failRevoke: true });
      const failed = await signOut();
      need(failed.state === "off" && failed.failure?.reason === "revoke_failed", `${failed.state} ${JSON.stringify(failed.failure)}`);
      need(!fs.existsSync(tokenFile), "token file still there after a failed revocation");
      need(revokedAll(was, from, false), "no revocation was attempted");
      await refused("read_total", /./);
      return `off, token file gone, both tokens revoked, call refused ("${said.slice(0, 80)}"); with revocation failing: revoke_failed, tokens gone`;
    });
    await step("k", "disconnect removes everything and stays gone", async () => {
      await signIn();
      need(fs.existsSync(tokenFile), "no token file to remove");
      await s.api("DELETE", `${W1}/${id}`);
      await eventually(async () => !(await listed()), "the wolf acknowledges the disconnect");
      need(!fs.existsSync(tokenFile), "token file still there");
      const before = s.requests().length;
      const said = await refused("read_total", /No service with that id/);
      await s.restartWolfd("w1");
      await refused("read_total", /No service with that id/);
      await sleep(7000);
      need(!(await listed()) && !fs.existsSync(tokenFile), "the service came back");
      need(s.requests().length === before, "requests reached the service after disconnect");
      return `token file gone, service removed; ${said}; 0 requests, also after a wolfd restart`;
    });
    await step("l", "no code, verifier or token in hub data, logs or transcripts", async () => {
      need(beforeSignOut, "step j did not take the scan before sign-out");
      const where = (hits) => [...new Set(hits.map((h) => `${h.kind} (${h.form}) in ${h.file}`))].join("; ");
      const file = path.relative(s.dir, tokenFile);
      const stray = beforeSignOut.found.filter((h) => !(h.file === file && h.form === "plain" && ["access", "refresh"].includes(h.kind)));
      need(!stray.length, `before sign-out: ${where(stray)}`);
      need(beforeSignOut.found.length === 2, `before sign-out the token file should hold the current two tokens, found ${beforeSignOut.found.length}`);
      const { secrets, found } = await held();
      need(!found.length, `at the end: ${where(found)}`);
      const counts = Object.entries(secrets).map(([kind, values]) => `${values.length} ${kind}`);
      need(
        Object.values(secrets).every((v) => v.length),
        `nothing to search for: ${counts}`,
      );
      const files = fs.readdirSync(s.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
      need(
        files.some((e) => e.name.endsWith(".sqlite")),
        "no transcript database was searched",
      );
      return `${counts.join(", ")} searched (plain, base64, base64url, hex) in ${files.length} files; before sign-out only the current two tokens, in the token file; at the end 0 hits`;
    });
  } finally {
    await s.stop({ keep });
    if (keep) console.log(`folder kept: ${s.dir}`);
  }
  console.log(`\n${results.map((r) => `${r.name} ${r.ok ? "pass" : "FAIL"}`).join(", ")}`);
  return results.every((r) => r.ok) ? 0 : 1;
}

const forms = (value) => ({
  plain: value,
  base64: Buffer.from(value).toString("base64"),
  base64url: Buffer.from(value).toString("base64url"),
  bearer: Buffer.from(`Bearer ${value}`).toString("base64"),
  hex: Buffer.from(value).toString("hex"),
});

function scan(dir, text) {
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
