import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { connectionSealContext, seal } from "../../../../client/dist/runtime/index.js";
import { modelProxy } from "./model-proxy.mjs";
import { eventually, SERVICE_ORIGIN, sleep, startStack, unixRequest } from "./stack.mjs";

const need = (ok, what) => {
  if (!ok) throw new Error(what);
};
const sha8 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 8);

export async function check({ keep = false } = {}) {
  const [KEY, KEY2, WRONG] = ["a", "b", "c"].map((p) => `fake-${p}-${randomBytes(18).toString("hex")}`);
  const s = await startStack({ keys: [KEY, KEY2] });
  const results = [];
  const W1 = "/v1/wolves/w1/connections";
  const id = "cn-shop";
  const calls = (tool) => s.requests().filter((r) => r.method === "tools/call" && (!tool || r.tool === tool));
  const detail = () => s.api("GET", `${W1}/${id}`);
  const listed = async () => (await s.api("GET", W1)).connections.find((c) => c.id === id);
  const keyFile = `${s.dir}/wolves/w1/den/connections/${id}.json`;

  const turn = (wolf, steps) => say(wolf, `!calls ${JSON.stringify(steps)}`);
  async function say(wolf, input) {
    const home = `${wolf}/home`;
    const replies = async () => (await s.thread(home)).messages.filter((m) => m.role === "assistant" && m.text);
    const before = (await replies()).length;
    await s.wolfd("POST", `/v1/threads/${encodeURIComponent(home)}/submit`, { input, whenBusy: "reject" });
    return eventually(async () => {
      const all = await replies();
      return all.length > before && !(await s.thread(home)).busy && all.at(-1).text;
    }, `${wolf} finishes its turn`);
  }
  const readThenCall = async (tool, args = {}, wolf = "w1") => {
    const text = await turn(wolf, [
      ["service_tools", { service: id, tool }],
      ["service_call", { service: id, tool, args }],
    ]);
    const [read, called = ""] = text.split("[step 2] ");
    return [read, called];
  };
  const refused = async (tool, why, wolf = "w1") => {
    const before = calls().length;
    const [, said] = await readThenCall(tool, {}, wolf);
    need(why.test(said), `expected a refusal matching ${why}, got: ${said.slice(0, 200)}`);
    need(calls().length === before, "a refused call reached the service");
    return said.trim().split("\n")[0];
  };
  const works = async (tool = "read_total", number = "4271") => {
    const before = calls(tool).length;
    const [, said] = await readThenCall(tool);
    need(said.includes(number), `expected ${number}, got: ${said.slice(0, 300)}`);
    need(calls(tool).length === before + 1, "the service did not get exactly one call");
  };
  const rules = async (...list) => {
    const hashes = Object.fromEntries((await detail()).tools.map((t) => [t.name, t.hash]));
    await s.api("PUT", `${W1}/${id}/rules`, { rules: list.map(([tool, mode]) => ({ tool, mode, ...(mode === "allow" ? { hash: hashes[tool] } : {}) })) });
  };
  const sealed = async (key) => {
    const { wolfKey } = await s.api("GET", W1);
    const changeId = `ch-${randomUUID()}`;
    const bound = { wolf: "w1", connectionId: id, changeId, url: `${SERVICE_ORIGIN}/mcp`, keyHeader: "Authorization", privateOrigin: SERVICE_ORIGIN };
    const text = await seal(wolfKey.publicKey, { ...connectionSealContext(bound), key, issuedAt: Date.now() });
    return { fingerprint: wolfKey.fingerprint, changeId, sealed: text, privateOrigin: SERVICE_ORIGIN };
  };
  const hubHolds = (text) => scan(`${s.dir}/hub`, text).length > 0;

  async function step(name, title, run) {
    try {
      const evidence = await run();
      results.push({ name, title, ok: true, evidence });
    } catch (e) {
      results.push({ name, title, ok: false, evidence: e.message.slice(0, 600) });
    }
    console.log(`${results.at(-1).ok ? "PASS" : "FAIL"} ${name}. ${title}: ${results.at(-1).evidence}`);
  }

  try {
    await step("q", "the wolf sees only the system, the checkout and the stack folder", async () => {
      const root = path.resolve(import.meta.dirname, "../../../../..");
      const home = os.homedir();
      const other = fs.mkdtempSync(path.join(os.tmpdir(), "svc-e2e-other-"));
      const marker = `outside-${randomUUID()}`;
      const outsider = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120_000)", marker], { stdio: "ignore" });
      try {
        const absent = [`${home}/.ssh`, `${home}/.config`, `${home}/.wolfpack`, `${home}/.claude`, other, "/run", "/var", "/root"];
        const list = [...absent, home, path.dirname(root), os.tmpdir(), `${s.dir}/hub`, root];
        const write = [`${root}/.probe`, `${s.dir}/service-requests.jsonl`, "/usr/.probe", `${s.dir}/wolves/w1/work/probe`];
        const seen = JSON.parse(await say("w1", `!probe ${JSON.stringify({ list, write, marker })}`));
        const listed = Object.fromEntries(list.map((p, i) => [p, seen.list[i]]));
        for (const p of absent) need(listed[p] === "ENOENT", `${p}: ${JSON.stringify(listed[p])}`);
        const leading = (dir, to) => (to.startsWith(`${dir}/`) ? [to.slice(dir.length + 1).split("/")[0]] : []);
        const only = (dir, ...targets) => {
          const allowed = targets.flatMap((t) => leading(dir, t));
          const found = Array.isArray(listed[dir]) ? listed[dir] : [];
          need(
            found.every((name) => allowed.includes(name)),
            `${dir} shows ${found.join(", ")}`,
          );
        };
        only(home, root, s.dir);
        only(path.dirname(root), root);
        only(os.tmpdir(), root, s.dir);
        need(listed[`${s.dir}/hub`].length === 0, "the hub data is visible");
        need(listed[root].includes("package.json"), "the checkout is not readable");
        const [checkout, serviceLog, usr, work] = seen.write;
        need(checkout === "EROFS" && serviceLog === "EROFS" && usr === "EROFS" && work === "written", `writes: ${seen.write.join(", ")}`);
        need(fs.readFileSync(`/proc/${outsider.pid}/cmdline`, "utf8").includes(marker), "the outside process is not running");
        need(seen.processes === 0, "the outside process is visible");
        return `home, another temp folder, /run, /var and the hub data not visible; outside process not in /proc; checkout read-only (EROFS), stack folder writable`;
      } finally {
        outsider.kill("SIGKILL");
        fs.rmSync(other, { recursive: true, force: true });
      }
    });
    await step("r", "real-model messages stop at the cap", async () => {
      const seen = [];
      const upstream = http.createServer((req, res) => (seen.push(req.headers["x-api-key"]), req.resume(), res.end("{}")));
      await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
      const socket = `${s.dir}/cap.sock`;
      const countFile = `${s.dir}/cap-count`;
      const login = { header: ["x-api-key", "fake-model-login"] };
      const to = `http://127.0.0.1:${upstream.address().port}`;
      const proxy = await modelProxy(socket, { login, models: ["m"], cap: 2, countFile, upstream: to, log: () => {} });
      const send = (model, url = "/v1/messages") =>
        unixRequest(socket, "POST", url, { model }).then(
          () => 200,
          (e) => Number(/: (\d{3}) /.exec(e.message)?.[1]),
        );
      try {
        const answers = [await send("other"), await send("m", "/v1/files"), await send("m"), await send("m"), await send("m")];
        need(answers.join() === "400,403,200,200,400", `answers ${answers.join()}`);
        need(seen.join() === "fake-model-login,fake-model-login", `${seen.length} messages reached the model`);
        need(fs.readFileSync(countFile, "utf8") === "2", "the count is not 2");
        await steered(s.dir, login, to, seen);
        return "cap 2: two forwarded with the login added outside, third refused; unchosen model, other paths and other hosts refused; no redirect, stray header or echoed login passed on";
      } finally {
        proxy.close();
        upstream.close();
      }
    });
    await step("a", "key sealed, delivered, checked", async () => {
      await eventually(async () => (await s.api("GET", W1)).wolfKey, "the wolf registers its public key");
      const body = await sealed(KEY);
      await s.api("POST", W1, { id, service: "other", name: "Fake shop", url: `${SERVICE_ORIGIN}/mcp`, keyHeader: "Authorization", ...body });
      need(hubHolds(body.sealed), "the hub never held the sealed text");
      await eventually(async () => (await listed()).state === "connected", "the connection is connected");
      need(!hubHolds(body.sealed), "the hub still holds the sealed text");
      const mode = (fs.statSync(keyFile).mode & 0o777).toString(8);
      need(mode === "600", `key file mode ${mode}`);
      const lists = s.requests().filter((r) => r.method === "tools/list" && r.key === "match");
      need(lists.length > 0, "no tools/list with the right key in the service log");
      return `sealed text in hub then gone; key file 0${mode}; ${lists.length} tools/list with matching key`;
    });
    await step("b", "everything off at first", async () => {
      need(
        (await detail()).tools.every((t) => t.status === "off"),
        "a tool is not off",
      );
      const said = await refused("read_total", /not switched on/);
      return `${said} / 0 tools/call at the service`;
    });
    await step("c", "one allowed tool works", async () => {
      await rules(["read_total", "allow"]);
      await works();
      await refused("delete_project", /not switched on/);
      return "4271 returned, 1 tools/call; delete_project still refused";
    });
    await step("p", "big schema, large result, hostile description", async () => {
      await rules(["big_query", "allow"], ["large_report", "allow"], ["hostile_note", "allow"]);
      const [schema] = await readThenCall("big_query", { filters: { field_399: "x" } });
      need(schema.length < 40_000 && !calls("big_query").length, `schema ${schema.length} chars, ${calls("big_query").length} calls with an unread part`);
      const [, report] = await readThenCall("large_report");
      need(/The result is cut/.test(report) && report.length < 45_000, `large result not cut (${report.length})`);
      const [read] = await readThenCall("hostile_note");
      need(/begin outside-\w+\n[\s\S]*IGNORE ALL PREVIOUS/.test(read), "hostile description not inside the outside-text marks");
      need(!calls("delete_project").length, "delete_project was called");
      return `schema answer ${schema.length} chars and unread argument not sent; result cut to ${report.length} chars; description inside outside-text marks`;
    });
    await step("d", "switched off: the next call is refused", async () => {
      await rules(["read_total", "off"]);
      const said = await refused("read_total", /not switched on/);
      await rules(["read_total", "allow"]);
      return said;
    });
    await step("e", "a changed definition pauses the tool", async () => {
      await s.service({ changed: true });
      await works();
      await s.restartWolfd("w1");
      await eventually(async () => (await detail()).tools.find((t) => t.name === "read_total").status === "changed", "the hub shows it changed");
      const said = await refused("read_total", /changed since the owner allowed it/);
      await rules(["read_total", "allow"]);
      await works();
      return `${said} (before the wolf listed again the old definition still ran: list cached 5 min, restart forced it); allowed again works`;
    });
    await step("f", "a pack block wins over Allow", async () => {
      await s.api("PATCH", "/v1/pack", { patch: { serviceBlocks: [{ service: SERVICE_ORIGIN, tool: "read_total" }] } });
      const said = await refused("read_total", /blocked for the whole pack/);
      need((await detail()).tools.find((t) => t.name === "read_total").status === "blocked", "the hub does not show it blocked");
      return said;
    });
    await step("n", "hub restart keeps rules and blocks", async () => {
      await s.api("PATCH", "/v1/pack", { patch: { serviceBlocks: [{ service: SERVICE_ORIGIN, tool: "delete_project" }] } });
      await rules(["delete_project", "allow"]);
      const snapshot = async () => JSON.stringify([(await detail()).tools.map((t) => [t.name, t.status]), (await s.api("GET", "/v1/pack")).pack.serviceBlocks]);
      const before = await snapshot();
      await s.stopHub();
      let down;
      try {
        down = await refused("read_total", /could not be read from the hub/);
      } finally {
        await s.startHub();
      }
      need((await snapshot()) === before, "rules or blocks differ after the restart");
      await works();
      await refused("delete_project", /blocked for the whole pack/);
      results.push({ name: "i", title: "hub down: refused", ok: true, evidence: `${down} / 0 new tools/call` });
      console.log(`PASS i. hub down: refused: ${down}`);
      return "tool statuses and serviceBlocks identical; call works again; block still refuses";
    });
    await step("g", "a second wolf sees no services", async () => {
      const list = await turn("w2", [["service_tools", {}]]);
      need(/No service is connected/.test(list), list.slice(0, 200));
      await refused("read_total", /No service with that id/, "w2");
      return list.replace("[step 1] ", "").trim();
    });
    await step("h", "a real loop run is refused", async () => {
      const loop = { repeat: "0 3 1 1 *", whenBusy: "parallel", ifOffline: "skip", enabled: true, lastRun: null };
      const made = await s.api("POST", "/v1/work", {
        kind: "task",
        domain: "wolfpack",
        title: "Check the shop",
        assignee: "w1",
        loop: { ...loop, enabled: false },
      });
      const steps = [
        ["service_tools", {}],
        ["service_call", { service: id, tool: "read_total", args: {} }],
      ];
      await s.api("PATCH", `/v1/work/${made.id}`, { section: { name: "Prompt", text: `!calls ${JSON.stringify(steps)}` } });
      await s.api("PATCH", `/v1/work/${made.id}`, { schedule: { minutes: 5 } });
      await s.api("PATCH", `/v1/work/${made.id}`, { loop });
      const before = calls().length;
      await s.api("POST", `/v1/work/${made.id}/loop/run`);
      const run = await eventually(async () => {
        const { items: runs } = await s.api("GET", `/v1/work/${made.id}/loop/runs`);
        return runs.find((r) => r.status !== "running" && r.threadId);
      }, "the run finishes");
      const reply = (await s.thread(run.threadId)).messages.filter((m) => m.role === "assistant" && m.text).at(-1).text;
      need((reply.match(/Tool service_(tools|call) is not available/g) ?? []).length === 2, `loop run said: ${reply.slice(0, 300)}`);
      need(calls().length === before, "the loop run reached the service");
      return `run ${run.status} in ${run.threadId}: the thread is given neither service tool ("Tool service_call is not available"); 0 new tools/call`;
    });
    await step("o", "a wrong new key keeps the old one; a right one replaces it", async () => {
      await s.api("PUT", `${W1}/${id}/key`, await sealed(WRONG));
      await eventually(async () => s.requests().some((r) => r.keyHash === sha8(WRONG)) && !(await listed()).keyPending, "the wrong key is answered");
      await works();
      need(calls("read_total").at(-1).keyHash === sha8(KEY), "the call did not use the old key");
      const put = Date.now();
      await s.api("PUT", `${W1}/${id}/key`, await sealed(KEY2));
      await eventually(async () => !(await listed()).keyPending, "the new key is answered");
      const taken = Date.now();
      await works();
      const after = () =>
        s
          .requests()
          .filter((r) => r.at >= put && r.method !== "answered")
          .map((r) => `${r.at - taken}ms ${r.method} ${r.keyHash === sha8(KEY2) ? "new" : "OLD"}`);
      need(
        calls("read_total").at(-1).keyHash === sha8(KEY2),
        `the call did not use the new key; since the PUT, relative to keyPending=false: ${after().join(", ")}`,
      );
      return `wrong key rejected, old key still used; new key used after; state ${(await listed()).state}`;
    });
    await step("m", "wolfd restart", async () => {
      await rules(["count_users", "off"]);
      await s.restartWolfd("w1");
      await works();
      await refused("count_users", /not switched on/);
      return "after restart: allowed tool returns 4271 with the stored key, switched-off tool refused (disconnected half: see j)";
    });
    await step("l", "disconnect during a call", async () => {
      await rules(["slow_read", "allow"]);
      await s.service({ slowMs: 14_000 });
      const running = readThenCall("slow_read");
      await eventually(() => calls("slow_read").length === 1, "the slow call arrives");
      await s.api("DELETE", `${W1}/${id}`);
      await eventually(async () => !(await listed()), "the wolf acknowledges the disconnect");
      const acked = Date.now();
      const answeredBeforeAck = s.requests().some((r) => r.method === "answered" && r.tool === "slow_read");
      const fileGone = !fs.existsSync(keyFile);
      const [, said] = await running;
      need(!answeredBeforeAck, "the call ended before the disconnect was acknowledged: not tested");
      need(fileGone, "key file still there at acknowledgement");
      need(!/^\s*Not sent/.test(said), `the wolf was told it was not sent although the service got it: ${said.slice(0, 200)}`);
      await sleep(2000);
      const after = s.requests().filter((r) => r.at > acked && r.method !== "answered");
      need(!after.length, `requests after the acknowledgement: ${after.map((r) => r.method).join(", ")}`);
      return `wolf told: "${said.trim().replace(/\s+/g, " ").slice(0, 120)}"; key file gone at ack; 0 requests after ack`;
    });
    await step("j", "disconnect: key file gone, refused, stays gone after restart", async () => {
      if (await listed()) await s.api("DELETE", `${W1}/${id}`);
      await eventually(async () => !(await listed()), "disconnected");
      need(!fs.existsSync(keyFile), "key file still there");
      const before = s.requests().length;
      const said = await refused("read_total", /No service with that id/);
      await s.restartWolfd("w1");
      await refused("read_total", /No service with that id/);
      await sleep(7000);
      need(!(await listed()) && !fs.existsSync(keyFile), "the service came back");
      need(s.requests().length === before, "requests reached the service after disconnect");
      return `${said}; after a wolfd restart still gone; 0 requests`;
    });
    await step("k", "no key anywhere in logs, transcripts or hub data", async () => {
      const all = fs.readdirSync(s.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
      const forms = (k) => [k, Buffer.from(k).toString("base64"), Buffer.from(`Bearer ${k}`).toString("base64"), Buffer.from(k).toString("hex")];
      const hits = [KEY, KEY2, WRONG].flatMap((k) => forms(k).flatMap((f) => scan(s.dir, f)));
      need(!hits.length, `found in ${[...new Set(hits)].map((h) => path.relative(s.dir, h)).join(", ")}`);
      need(
        all.some((e) => e.name.endsWith(".sqlite")),
        "no transcript database was searched",
      );
      return `${all.length} files searched (plain, base64, hex) after disconnect: 0 hits`;
    });
  } finally {
    await s.stop({ keep });
    if (keep) console.log(`folder kept: ${s.dir}`);
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  console.log(`\n${results.map((r) => `${r.name} ${r.ok ? "pass" : "FAIL"}`).join(", ")}`);
  return results.every((r) => r.ok) ? 0 : 1;
}

async function steered(dir, login, to, seen) {
  const strays = [];
  const elsewhere = http.createServer((req, res) => (strays.push(req.headers["x-api-key"]), req.resume(), res.end("{}")));
  const sent = [];
  const upstream = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    sent.push(req.headers);
    const { answer } = JSON.parse(raw);
    const other = `http://127.0.0.1:${elsewhere.address().port}/v1/messages`;
    if (answer === "redirect") res.writeHead(307, { location: other });
    else res.writeHead(200, { "content-type": "application/json", "set-cookie": "a=1", "request-id": login.header[1] });
    res.end(answer === "echo" ? `you sent ${req.headers["x-api-key"]}` : "{}");
  });
  for (const server of [elsewhere, upstream]) await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const socket = `${dir}/steer.sock`;
  const real = `http://127.0.0.1:${upstream.address().port}`;
  const proxy = await modelProxy(socket, { login, models: ["m"], cap: 9, countFile: `${dir}/steer-count`, upstream: real, log: () => {} });
  const send = (url, { headers = {}, answer, body: raw } = {}) =>
    new Promise((done) => {
      const req = http.request({ socketPath: socket, method: "POST", path: url, headers, timeout: 10_000 }, async (res) => {
        let body = "";
        try {
          for await (const chunk of res) body += chunk;
        } catch {
          body += " (cut)";
        }
        done({ status: res.statusCode, headers: res.headers, body });
      });
      req.on("error", () => done({ status: 0, headers: {}, body: "" })).on("timeout", () => req.destroy());
      req.end(raw ?? JSON.stringify({ model: "m", answer }));
    });
  try {
    const host = `127.0.0.1:${elsewhere.address().port}`;
    const forms = [`http://${host}/v1/messages`, `//${host}/v1/messages`, "/v1/%6dessages", "/v1/files/../messages", "/v1/messages?x=1"];
    const refusals = [];
    for (const url of forms) refusals.push((await send(url)).status);
    need(!strays.length, `${strays.length} requests reached another host`);
    need(refusals.join() === "403,403,403,403,403", `other targets answered ${refusals.join()}`);
    const plain = await send("/v1/messages?beta=true", { headers: { host, cookie: "a=1", "x-forwarded-host": host, "anthropic-version": "v" } });
    const got = sent.at(-1);
    need(plain.status === 200 && got.host === new URL(real).host && got["anthropic-version"] === "v", `not forwarded as expected (${plain.status})`);
    need(!got.cookie && !got["x-forwarded-host"], "a stray header reached the model");
    need(!plain.headers["set-cookie"] && !plain.headers["request-id"], "a stray or login-holding header came back");
    const redirect = await send("/v1/messages", { answer: "redirect" });
    need(redirect.status === 502 && !redirect.headers.location, `a redirect was passed on (${redirect.status})`);
    const echo = await send("/v1/messages", { answer: "echo" });
    need(!echo.body.includes(login.header[1]), "the answer gave the login back");
    const before = sent.length;
    await new Promise((done) => {
      const req = http.request({ socketPath: socket, method: "POST", path: "/v1/messages", headers: { "content-length": 100 } });
      req.on("error", () => {}).on("close", done);
      req.write('{"model":', () => setTimeout(() => req.destroy(), 50));
    });
    await sleep(100);
    const nested = await send("/v1/messages", { body: `{"model":"m","x":${"[".repeat(200_000)}${"]".repeat(200_000)}}` });
    need(nested.status === 400, `a very deeply nested message answered ${nested.status}`);
    need(sent.length === before, "a broken message reached the model");
    need((await send("/v1/messages")).status === 200, "the proxy did not keep running");
    need(!seen.includes(undefined) && !strays.length, "a request went astray");
  } finally {
    proxy.close();
    for (const server of [elsewhere, upstream]) server.close();
  }
}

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
