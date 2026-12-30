import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { changeId, forms, hash, need, scan, stepper, turns, wolfConnection } from "./check-kit.mjs";
import { eventually, sleep, startStack, WOLVES } from "./stack.mjs";

const CLIENT = { id: "123-e2e.apps.googleusercontent.com", secret: "fake-client-secret-for-the-e2e" };
const URL_ = "https://www.googleapis.com/?gmail=draft&calendar=move";
const scope = (name) => `https://www.googleapis.com/auth/${name}`;
const ASKED = ["gmail.readonly", "gmail.drafts", "calendar.events.owned"].map(scope);
const ON = [
  "add_event",
  "create_draft",
  "get_event",
  "list_drafts",
  "list_events",
  "read_message",
  "read_thread",
  "search_messages",
  "update_draft",
  "update_event",
];
const API_HOSTS = new Set(["gmail.googleapis.com", "www.googleapis.com"]);
const HOSTS = ["accounts.google.com", "oauth2.googleapis.com", ...API_HOSTS];

function prepare(dir) {
  const tls = `${dir}/tls`;
  fs.mkdirSync(tls, { mode: 0o700 });
  const openssl = (...args) => execFileSync("openssl", args, { stdio: "pipe" });
  const key = (out) => ["-newkey", "rsa:2048", "-nodes", "-keyout", `${tls}/${out}`];
  openssl("req", "-x509", ...key("ca.key"), "-out", `${dir}/ca.pem`, "-days", "1", "-subj", "/CN=e2e fake CA");
  openssl("req", ...key("key.pem"), "-out", `${tls}/request.pem`, "-subj", "/CN=fake Google");
  fs.writeFileSync(`${tls}/ext`, `subjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(",")}\nextendedKeyUsage=serverAuth\n`);
  const sign = ["-CA", `${dir}/ca.pem`, "-CAkey", `${tls}/ca.key`, "-CAserial", `${tls}/serial`, "-CAcreateserial"];
  openssl("x509", "-req", "-in", `${tls}/request.pem`, ...sign, "-days", "1", "-extfile", `${tls}/ext`, "-out", `${tls}/cert.pem`);
  return {
    hidden: [tls],
    wolfArgs: ["--fake-google-ca", `${dir}/ca.pem`],
    serviceEnv: { E2E_TLS_DIR: tls, E2E_GOOGLE_CLIENT: JSON.stringify(CLIENT) },
  };
}

async function isolated(turn) {
  const asked = {
    addresses: [
      ["10.77.0.2", 443],
      ["1.1.1.1", 443],
      ["8.8.8.8", 443],
    ],
    names: ["example.com", "accounts.google.com"],
  };
  const seen = [];
  for (const wolf of WOLVES) {
    const { direct, lookup, routes } = JSON.parse(await turn.ask(wolf, `!net ${JSON.stringify(asked)}`));
    const [fake, ...outside] = direct;
    need(fake === "connected", `${wolf} cannot reach the fake: ${fake}`);
    need(!outside.includes("connected"), `${wolf} has a route to the internet: ${direct}`);
    need(!lookup.some((l) => l.startsWith("resolved")), `${wolf} can look names up: ${lookup}`);
    need(routes.length === 1 && routes[0].startsWith("wolf0 "), `${wolf} has other routes: ${routes}`);
    seen.push(`${wolf}: fake ${fake}; 1.1.1.1 and 8.8.8.8 ${outside.join(", ")}; lookups ${lookup.join(", ")}; only route ${routes[0]}`);
  }
  return seen.join("\n  ");
}

export async function checkGoogle({ keep = false } = {}) {
  const received = [];
  const service = fileURLToPath(new URL("./fake-google.mjs", import.meta.url));
  const s = await startStack({ keys: [], service, prepare, received });
  const results = [];
  const turn = turns(s);
  const requests = () => s.requests();
  const since = (from) => requests().slice(from);
  const revokes = () => requests().filter((r) => r.path === "/revoke").length;
  const apiSince = (from) =>
    since(from)
      .filter((r) => API_HOSTS.has(r.host))
      .map((r) => `${r.method} ${r.path}`);
  const scopes = (kind) => s.service({ signIn: kind });

  const connection = (wolf, id) => {
    const owner = wolfConnection(s, { wolf, id, url: URL_ });
    const tokenFile = `${s.dir}/wolves/${wolf}/den/connections/tokens/${id}.json`;
    const record = `${s.dir}/wolves/${wolf}/den/connections/${id}.json`;
    const create = () => s.api("POST", owner.base, { id, service: "google", name: "Google", url: URL_, auth: "oauth", changeId: attempts.at(-1) });
    const attempts = [];
    const c = {
      ...owner,
      wolf,
      id,
      tokenFile,
      record,
      async add() {
        await eventually(async () => (await s.api("GET", owner.base)).wolfKey, `${wolf} registers its public key`);
        attempts.push(changeId());
        await create();
        return attempts.at(-1);
      },
      async offer() {
        const attempt = changeId();
        await s.api("POST", `${owner.base}/${id}/sign-in`, { changeId: attempt });
        return owner.offered(attempt);
      },
      async finish(offer) {
        return owner.paste(offer, (await s.service({ browse: offer.authorizeUrl })).location);
      },
      async signIn(offer) {
        const after = await c.finish(offer ?? (await c.offer()));
        need(after.state === "connected" && !after.failure, `sign-in ended ${after.state} ${JSON.stringify(after.failure)}`);
        await eventually(async () => (await owner.detail()).tools.some((t) => t.status === "allowed"), "the tools are listed");
      },
      async call(tool, args) {
        const text = await turn(wolf, [
          ["service_tools", { service: id, tool }],
          ["service_call", { service: id, tool, args }],
        ]);
        return (text.split("[step 2] ")[1] ?? text).trim();
      },
      search: () => c.call("search_messages", { query: "from:alice@example.com" }),
      async works() {
        const from = requests().length;
        const said = await c.search();
        need(said.startsWith("Done."), `search failed: ${said.slice(0, 300)}`);
        const sent = apiSince(from);
        need(isDeepStrictEqual(sent, ["GET /gmail/v1/users/me/messages"]), `search sent ${JSON.stringify(sent)}`);
      },
      async disconnect(query = "") {
        await s.api("DELETE", `${owner.base}/${id}${query}`);
        await eventually(async () => !(await owner.listed()), "the wolf acknowledges the disconnect");
        need(!fs.existsSync(tokenFile) && !fs.existsSync(record), "the wolf still holds files of the connection");
      },
    };
    return c;
  };
  const w1 = connection("w1", "cn-google");
  const w2 = connection("w2", "cn-google");

  const step = stepper(results, () => s.service({ reset: true }));
  const sameLists = (got, granted) => {
    const want = { requested: ASKED, ...(granted ? { granted } : {}) };
    need(isDeepStrictEqual(got, want), `permissions were ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
  };
  async function held() {
    const found = [];
    const secrets = { clientSecret: [CLIENT.secret], ...(await s.service({ read: true })) };
    for (const [kind, values] of Object.entries(secrets))
      for (const value of values)
        for (const [form, text] of Object.entries(forms(value))) {
          for (const file of scan(s.dir, text)) found.push({ kind, form, file: path.relative(s.dir, file) });
          if (received.some((r) => r.includes(text))) found.push({ kind, form, file: "a response to the owner" });
        }
    return { secrets, found };
  }
  const allowedIn = { clientSecret: /^(hub\/google-client\/client\.json|wolves\/w\d\/den\/connections\/tokens\/[\w-]+\.json)$/ };
  allowedIn.access = allowedIn.refresh = /^wolves\/w\d\/den\/connections\/tokens\/[\w-]+\.json$/;
  const stray = (found) => found.filter((h) => !(h.form === "plain" && allowedIn[h.kind]?.test(h.file)));
  const where = (found) => [...new Set(found.map((h) => `${h.kind} (${h.form}) in ${h.file}`))].sort().join("; ");
  let connected;

  try {
    const proof = await isolated(turn);
    console.log(`only the fake is reachable:\n  ${proof}`);

    await step("a", "no saved Google project: the wolf says so, nothing goes to Google", async () => {
      await w1.add();
      const after = await eventually(async () => {
        const c = await w1.listed();
        return c.failure && !c.signInPending && c;
      }, "the wolf answers the sign-in start");
      need(after.failure.message === "No Google project is saved on the hub", JSON.stringify(after.failure));
      need(!after.signIn && !fs.existsSync(w1.tokenFile), "a sign-in was offered");
      need(requests().length === 0, `requests reached Google: ${JSON.stringify(requests())}`);
      return `${after.failure.reason} "${after.failure.message}", state ${after.state}; 0 requests`;
    });
    await s.api("PUT", "/v1/google-client", { clientId: CLIENT.id, clientSecret: CLIENT.secret });

    await step("b", "a missing, shorter or longer permission list stores nothing", async () => {
      const said = [];
      for (const [kind, granted] of [
        ["missing", undefined],
        ["shorter", ASKED.slice(0, -1)],
        ["longer", [...ASKED, scope("drive")]],
      ]) {
        await scopes(kind);
        const before = revokes();
        const after = await w1.finish(await w1.offer());
        need(after.state === "needs_sign_in" && after.failure?.reason === "wrong_permissions", `${kind}: ${after.state} ${JSON.stringify(after.failure)}`);
        sameLists(after.failure.permissions, granted);
        need(!fs.existsSync(w1.tokenFile), `${kind}: a token file was stored`);
        need(!fs.existsSync(w1.record), `${kind}: the wolf has a record`);
        need(revokes() - before === 2, `${kind}: ${revokes() - before} revoke requests, wanted 2`);
        said.push(`${kind}: granted ${granted ? granted.length : "not listed"} of ${ASKED.length} asked, 2 revokes`);
      }
      return `needs_sign_in, no token file, no record; ${said.join("; ")}`;
    });

    await step("c", "the exact list connects with the starting rules; reads and drafts send once", async () => {
      await w1.signIn();
      const tools = (await w1.detail()).tools;
      const on = tools
        .filter((t) => t.status === "allowed")
        .map((t) => t.name)
        .sort();
      need(isDeepStrictEqual(on, ON), `switched on: ${on}`);
      await w1.works();
      let from = requests().length;
      const drafted = await w1.call("create_draft", { to: ["alice@example.com"], subject: "Hello", body: "A draft." });
      need(drafted.includes("Draft draft1 saved"), drafted.slice(0, 300));
      need(isDeepStrictEqual(apiSince(from), ["POST /gmail/v1/users/me/drafts"]), `create_draft sent ${apiSince(from)}`);
      from = requests().length;
      const deleted = await w1.call("delete_event", { eventId: "ev1" });
      need(/not switched on/.test(deleted), deleted.slice(0, 300));
      need(requests().length === from, `refused calls sent ${JSON.stringify(since(from))}`);
      const added = await w1.call("add_event", { title: "Focus", start: "2027-01-06", end: "2027-01-07" });
      const moved = await w1.call("update_event", { eventId: "ev1", title: "Planning, moved" });
      need(added.startsWith("Done.") && moved.startsWith("Done."), `${added.slice(0, 200)} / ${moved.slice(0, 200)}`);
      return `connected, ${on.length} tools on, delete_event off; search 1 request, create_draft 1; delete_event 0`;
    });

    await step("invite", "an invitation can't be allowed, is refused and sends nothing", async () => {
      const tool = (await w1.detail()).tools.find((t) => t.name === "invite_people");
      need(tool.status !== "allowed", "invite_people is switched on");
      const refusal = await s.api("PUT", `${w1.base}/${w1.id}/rules`, { rules: [{ tool: tool.name, mode: "allow", hash: tool.hash }] }).then(
        () => "accepted",
        (e) => e.message,
      );
      need(/: 409 .*cannot be allowed/.test(refusal), `allowing invite_people: ${refusal}`);
      const from = requests().length;
      const guests = ["bob@example.com", "carol@example.com"];
      for (const args of [
        { guests, title: "Sync", start: "2027-01-06", end: "2027-01-07" },
        { guests, eventId: "ev1" },
      ]) {
        const said = await w1.call("invite_people", args);
        need(/not switched on/.test(said), said.slice(0, 300));
      }
      need(requests().length === from, `refused invitations sent ${JSON.stringify(since(from))}`);
      return "can't be allowed (409); a new and an existing event both refused; 0 requests";
    });

    await step("d", "a longer list over a working sign-in changes nothing", async () => {
      const before = hash(fs.readFileSync(w1.tokenFile));
      const revoked = revokes();
      await scopes("longer");
      const after = await w1.finish(await w1.offer());
      need(after.state === "connected" && after.failure?.reason === "wrong_permissions", `${after.state} ${JSON.stringify(after.failure)}`);
      sameLists(after.failure.permissions, [...ASKED, scope("drive")]);
      need(revokes() === revoked, `${revokes() - revoked} revoke requests`);
      need(hash(fs.readFileSync(w1.tokenFile)) === before, "the token file changed");
      await w1.works();
      return `connected with the failure shown, 0 revokes, token file unchanged, search works`;
    });

    await step("e", "a wrong list while another wolf uses Google revokes nothing", async () => {
      await w2.add();
      const offer = await eventually(async () => (await w2.listed()).signIn, "w2 offers a sign-in");
      need((await w2.listed()).googleShared, "the hub does not mark w2's connection as shared");
      const revoked = revokes();
      await scopes("shorter");
      const after = await w2.finish(offer);
      need(after.failure?.reason === "wrong_permissions" && !fs.existsSync(w2.tokenFile), `${after.state} ${JSON.stringify(after.failure)}`);
      need(revokes() === revoked, `${revokes() - revoked} revoke requests`);
      await w1.works();
      await scopes("exact");
      await w2.signIn();
      return "w2's first sign-in refused with 0 revokes and nothing stored; w1 still works; w2 then connected";
    });

    await step("f", "renewal: a different list stops the sign-in, no list carries on", async () => {
      const renewed = async (kind) => {
        await s.service({ life: 4 });
        await w1.signIn();
        await s.service({ life: 3600, renewal: kind });
        await sleep(5000);
        const from = requests().length;
        const said = await w1.search();
        need(
          since(from).some((r) => r.grant === "refresh_token" && r.status === 200),
          "the sign-in was not renewed",
        );
        return { said, from };
      };
      const revoked = revokes();
      const stopped = [];
      for (const kind of ["shorter", "longer"]) {
        const { said, from } = await renewed(kind);
        need(said.startsWith("Not sent") && /changed this sign-in's permissions/.test(said), `${kind}: ${said.slice(0, 300)}`);
        const after = await eventually(async () => {
          const c = await w1.listed();
          return c.state === "needs_sign_in" && c;
        }, "the hub shows needs_sign_in");
        const again = await w1.search();
        need(again.startsWith("Not sent"), again.slice(0, 200));
        need(apiSince(from).length === 0, `${kind}: API requests after the renewal: ${apiSince(from)}`);
        stopped.push(`${kind}: ${after.state}, 0 API requests`);
      }
      const { said, from } = await renewed("missing");
      need(said.startsWith("Done.") && apiSince(from).length === 1, `no list: ${said.slice(0, 200)} ${apiSince(from)}`);
      need((await w1.listed()).state === "connected", "no list: not connected");
      need(revokes() === revoked, `${revokes() - revoked} revoke requests`);
      return `${stopped.join("; ")}; no list: search done, connected; 0 revokes`;
    });

    connected = await held();

    await step("g", "disconnect revokes only for the last wolf, or when asked", async () => {
      let revoked = revokes();
      await w1.disconnect();
      need(revokes() === revoked, `default disconnect made ${revokes() - revoked} revokes`);
      await w2.works();
      const again = connection("w1", "cn-google-2");
      await again.add();
      await again.signIn(await eventually(async () => (await again.listed()).signIn, "w1 offers a sign-in"));
      revoked = revokes();
      await again.disconnect("?revokeAll=1");
      need(revokes() - revoked === 2, `revokeAll made ${revokes() - revoked} revokes`);
      revoked = revokes();
      await w2.disconnect();
      need(revokes() - revoked === 2, `the last wolf's disconnect made ${revokes() - revoked} revokes`);
      return "with w2 connected: default 0 revokes and w2 still works, revokeAll 2; last wolf 2";
    });

    await step("h", "no mail is sent and every calendar write is silent", async () => {
      const all = requests();
      const sends = all.filter((r) => /\/(messages|drafts)\/send\b/i.test(r.path) || (r.host === "gmail.googleapis.com" && /send/i.test(r.path)));
      need(!sends.length, `send requests: ${JSON.stringify(sends)}`);
      const writes = all.filter((r) => r.path.startsWith("/calendar/") && r.method !== "GET");
      need(writes.length >= 2, "no calendar write to judge");
      const loud = writes.filter((r) => new URLSearchParams(r.query).getAll("sendUpdates").join() !== "none");
      need(!loud.length, `calendar writes that may mail guests: ${JSON.stringify(loud)}`);
      return `${all.length} requests, 0 to a send route; ${writes.length} calendar writes (${writes.map((r) => r.method)}), all sendUpdates=none`;
    });

    await step("i", "the client secret and tokens stay in client.json and the wolf's token file", async () => {
      need(connected, "no scan was taken while the wolves were connected");
      need(!stray(connected.found).length, `while connected: ${where(stray(connected.found))}`);
      const places = new Set(connected.found.map((h) => h.file));
      need(places.has("hub/google-client/client.json") && [...places].some((f) => f.includes("/tokens/")), `the scan missed the known places: ${[...places]}`);
      const { secrets, found } = await held();
      need(!stray(found).length, `at the end: ${where(stray(found))}`);
      need(
        found.every((h) => h.file === "hub/google-client/client.json"),
        `left after disconnect: ${where(found)}`,
      );
      const files = fs.readdirSync(s.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
      need(
        files.some((e) => e.name.endsWith(".sqlite")),
        "no transcript database was searched",
      );
      const counts = Object.entries(secrets).map(([kind, values]) => `${values.length} ${kind}`);
      return `${counts.join(", ")} searched in ${files.length} files and ${received.length} owner responses; while connected only in ${[...places].sort().join(", ")}; at the end only client.json`;
    });
  } finally {
    await s.stop({ keep });
    if (keep) console.log(`folder kept: ${s.dir}`);
  }
  console.log(`\n${results.map((r) => `${r.name} ${r.ok ? "pass" : "FAIL"}`).join(", ")}`);
  return results.length === 10 && results.every((r) => r.ok) ? 0 : 1;
}
