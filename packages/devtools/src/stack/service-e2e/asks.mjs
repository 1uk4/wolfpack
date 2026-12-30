import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { eventually, SERVICE_ORIGIN, sleep } from "./stack.mjs";

const W = "/v1/wolves/w1/connections";
const ID = "cn-ask";
const TOOL = "read_total";
const TWO_POLLS = 11_000;

const need = (ok, what) => {
  if (!ok) throw new Error(what);
};

async function connect(s, key) {
  await eventually(async () => (await s.api("GET", W)).wolfKey, "the wolf registers its public key");
  const body = await s.sealed("w1", ID, key);
  await s.api("POST", W, { id: ID, service: "other", name: "Ask shop", url: `${SERVICE_ORIGIN}/mcp`, keyHeader: "Authorization", ...body });
  await eventually(async () => (await s.api("GET", W)).connections.find((c) => c.id === ID)?.state === "connected", "the connection is connected");
  await eventually(async () => (await s.api("GET", `${W}/${ID}`)).tools.some((t) => t.name === TOOL), "the tool list arrives");
  await setMode(s, "ask");
}

async function setMode(s, mode) {
  const { hash } = (await s.api("GET", `${W}/${ID}`)).tools.find((t) => t.name === TOOL);
  await s.api("PUT", `${W}/${ID}/rules`, { rules: [{ tool: TOOL, mode, ...(mode === "off" ? {} : { hash }) }] });
}

const callSteps = (args) => [
  ["service_tools", { service: ID, tool: TOOL }],
  ["service_call", { service: ID, tool: TOOL, args }],
];

async function fileCall(s, thread, args) {
  const said = await s.turn(thread, callSteps(args));
  const id = /Waiting for the owner \((ask-[\w-]+),/.exec(said)?.[1];
  need(id, `not filed: ${said.split("[step 2] ")[1]?.slice(0, 300)}`);
  return id;
}

export async function waitingAsk(s, key) {
  await connect(s, key);
  return fileCall(s, "w1/home", { ref: "by-hand" });
}

export async function asks({ s, step, key, output }) {
  let thread;
  const calls = () => s.requests().filter((r) => r.method === "tools/call");
  const fresh = () => ({ ref: `arg-${randomBytes(8).toString("hex")}` });
  const receipt = ({ ref }) => `receipt-${[...ref].reverse().join("")}`;
  const approve = (id) => s.api("POST", `/v1/work/requests/${id}/approve`, {});
  const ask = async (id) => (await s.api("GET", `/v1/work/requests/${id}`)).request.ask;
  const waiting = async () => (await s.api("GET", "/v1/work/requests?include=tool_call&status=pending")).requests.filter((r) => r.kind === "tool_call");
  const told = async (id, at = thread) =>
    (await s.thread(at)).messages.filter((m) => m.role === "user" && m.text.startsWith("Service call ") && m.text.includes(`[tool-ask:${id}]`));
  const followUp = async (id) => {
    const [first] = await eventually(async () => {
      const all = await told(id);
      return all.length && all;
    }, `the thread is told about ${id}`);
    await s.idle(thread);
    return first.text;
  };
  const once = async (id) => {
    need((await told(id)).length === 1, `told ${(await told(id)).length} times`);
    need((await told(id, "w1/home")).length === 0, "the home thread was told too");
  };
  const count = (before, n) => {
    const got = calls().length - before;
    need(got === n, `expected ${n} tools/call, the service got ${got}`);
    return `${got} tools/call`;
  };
  const sameArgs = (args) => need(JSON.stringify(calls().at(-1).args) === JSON.stringify(args), `sent ${JSON.stringify(calls().at(-1).args)}`);
  const ran = async (id, args, before) => {
    const text = await followUp(id);
    need(text.includes("ran after the owner allowed it") && text.includes(receipt(args)), `told: ${text.slice(0, 300)}`);
    await sleep(TWO_POLLS);
    count(before, 1);
    sameArgs(args);
    await once(id);
    need((await ask(id)).state === "done", `the hub says ${(await ask(id)).state}`);
  };
  const refusedWith = async (id, why, before, state) => {
    const text = await followUp(id);
    await sleep(TWO_POLLS);
    count(before, 0);
    need(why.test(text), `told: ${text.slice(0, 300)}`);
    await once(id);
    need((await ask(id)).state === state, `the hub says ${(await ask(id)).state}`);
    return `0 tools/call; told "${text.split("\n")[0]}"`;
  };

  await step("ask-0", "a service with a tool that asks first, and a feature thread to ask from", async () => {
    await s.service({ changed: false, slowMs: 8000, hold: false });
    await s.api("PATCH", "/v1/pack", { patch: { serviceBlocks: [] } });
    await connect(s, key);
    const item = await s.api("POST", "/v1/work", { kind: "feature", domain: "wolfpack", title: "Ask about the shop", assignee: "w1" });
    thread = (await s.wolfd("POST", "/v1/threads", { wolf: "w1", kind: "feature", workItemId: item.id })).id;
    await s.idle(thread);
    return `connected, ${TOOL} asks first, thread ${thread}`;
  });

  await step("ask-a", "approve: nothing before, then exactly the approved call, told once", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    await sleep(TWO_POLLS);
    count(before, 0);
    await approve(id);
    await ran(id, args, before);
    return "0 tools/call before approval, 1 after with the filed arguments; result once in the asking thread";
  });

  await step("ask-b", "decline: nothing is sent and the thread is told", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    await s.api("POST", `/v1/work/requests/${id}/reject`, { reason: "not today" });
    return refusedWith(id, /the owner declined it\. Reason: not today/, before, "declined");
  });

  await step("ask-c", "the same call again while waiting is one ask", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    const again = await fileCall(s, thread, args);
    need(again === id, `a second ask: ${again}`);
    const listed = (await waiting()).map((r) => r.id);
    need(listed.join() === id, `waiting: ${listed.join()}`);
    count(before, 0);
    await approve(id);
    await ran(id, args, before);
    return "one ask listed, 1 tools/call after approval";
  });

  await step("ask-d", "a wolf or machine token cannot approve; a changed digest or second attempt cannot claim", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    const { digest } = await ask(id);
    for (const [who, token] of Object.entries(s.tokens)) {
      const r = await s.post(token, `/v1/work/requests/${id}/approve`, {});
      need(r.status === 403, `${who} token approve: ${r.status} ${r.message}`);
    }
    need((await ask(id)).state === "pending", "a forged approval changed the ask");
    const claim = (body) => s.post(s.tokens.wolf, `/v1/wolves/w1/tool-asks/${id}/claim`, body);
    const refused = async (body, why) => {
      const r = await claim(body);
      need(r.status === 409 && why.test(r.message), `claim: ${r.status} ${r.message}`);
    };
    await s.signalWolfd("w1", "SIGSTOP");
    try {
      await approve(id);
      await refused({ attempt: crypto.randomUUID(), digest: "0".repeat(64) }, /digest is not the approved one/);
      await s.service({ hold: true });
    } finally {
      await s.signalWolfd("w1", "SIGCONT");
    }
    try {
      await eventually(() => calls().length === before + 1, "the call arrives");
      await refused({ attempt: crypto.randomUUID(), digest }, /another attempt has this call/);
    } finally {
      await s.service({ hold: false });
    }
    await followUp(id);
    await refused({ attempt: crypto.randomUUID(), digest }, /is done/);
    await ran(id, args, before);
    return "approve 403 for both tokens; wrong digest, second attempt while sending and after done all 409; 1 tools/call";
  });

  await step("ask-e1", "switched off after the approval, before sending: nothing is sent", async () => {
    const before = calls().length;
    const id = await fileCall(s, thread, fresh());
    await s.signalWolfd("w1", "SIGSTOP");
    try {
      await approve(id);
      await setMode(s, "off");
    } finally {
      await s.signalWolfd("w1", "SIGCONT");
    }
    try {
      return await refusedWith(id, /The tool was turned off\./, before, "void");
    } finally {
      await setMode(s, "ask");
    }
  });

  await step("ask-e2", "definition changed after filing: nothing is sent", async () => {
    const before = calls().length;
    const id = await fileCall(s, thread, fresh());
    await s.service({ changed: true });
    try {
      await approve(id);
      return await refusedWith(id, /definition changed/i, before, "not_sent");
    } finally {
      await s.service({ changed: false });
      await s.restartWolfd("w1");
      await eventually(async () => (await s.api("GET", `${W}/${ID}`)).tools.find((t) => t.name === TOOL).status === "ask", "the old definition is back");
    }
  });

  await step("ask-f", "wolfd killed while the ask waits: it runs once after the restart", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    await s.restartWolfd("w1", "SIGKILL");
    const rows = async () => ((await s.thread(thread)).pendingCards ?? []).map((p) => p.card.meta?.askId);
    await eventually(async () => (await rows()).includes(id), "the row is back in the thread");
    count(before, 0);
    await approve(id);
    await ran(id, args, before);
    return "row back after SIGKILL; 1 tools/call";
  });

  await step("ask-g", "wolfd killed while the service holds the call: unknown, never sent again", async () => {
    const before = calls().length;
    const id = await fileCall(s, thread, fresh());
    await s.service({ hold: true });
    try {
      await approve(id);
      await eventually(() => calls().length === before + 1, "the call arrives");
      await s.restartWolfd("w1", "SIGKILL");
    } finally {
      await s.service({ hold: false });
    }
    const text = await followUp(id);
    count(before, 1);
    need(/UNKNOWN whether it ran/.test(text), `told: ${text.slice(0, 300)}`);
    await eventually(async () => (await ask(id)).state === "unknown", "the hub shows unknown");
    await sleep(TWO_POLLS + 5000);
    count(before, 1);
    await once(id);
    return `1 tools/call after three more polls; hub and thread say unknown`;
  });

  await step("ask-h", "hub restarted while the ask waits: it survives and runs once", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    await s.stopHub();
    try {
      await sleep(TWO_POLLS);
    } finally {
      await s.startHub();
    }
    need((await ask(id)).state === "pending", `after the restart: ${(await ask(id)).state}`);
    count(before, 0);
    await approve(id);
    await ran(id, args, before);
    return "pending after the restart; 1 tools/call";
  });

  await step("ask-j", "arguments and result stay out of logs and needs-you; the key out of thread, asks and ledger", async () => {
    const [args, before] = [fresh(), calls().length];
    const id = await fileCall(s, thread, args);
    const needs = async () => JSON.stringify(await s.api("GET", "/v1/needs-you"));
    const pending = await eventually(async () => {
      const all = await needs();
      return all.includes(id) && all;
    }, "needs-you lists the ask");
    await approve(id);
    await ran(id, args, before);
    const secret = [args.ref, receipt(args)];
    for (const text of [pending, await needs()]) need(!secret.some((x) => text.includes(x)), "needs-you shows arguments or the result");
    const files = fs
      .readdirSync(s.dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => `${e.parentPath}/${e.name}`);
    const read = (f) => fs.readFileSync(f, "utf8");
    const logs = files.filter((f) => f.endsWith(".log"));
    const logged = [...logs.map(read), output()].join("\n");
    need(logged.includes(`${id} done`), "the wolf's log was not captured");
    need(!secret.some((x) => logged.includes(x)), "a log holds arguments or the result");
    const stores = files.filter((f) => f.includes("/connections/") && /asks/.test(f));
    const inStores = stores.map(read).join("\n");
    need(inStores.includes(id) && stores.some((f) => f.endsWith("tool-asks.json")) && stores.some((f) => f.includes("/hub/")), `stores: ${stores}`);
    const transcript = JSON.stringify(await s.thread(thread));
    need(transcript.includes(args.ref) && !transcript.includes(key) && !inStores.includes(key), "the key is in the thread, the asks store or the ledger");
    return `${logs.length} log files and the hub's output clean; needs-you listed the ask without content; key not in thread or ${stores.length} stores; 1 tools/call`;
  });

  await step("ask-i", "disconnect with an ask waiting: nothing is sent and the ask is closed", async () => {
    const before = calls().length;
    const id = await fileCall(s, thread, fresh());
    await s.api("DELETE", `${W}/${ID}`);
    await approve(id).then(
      () => need(false, "a closed ask was approved"),
      (e) => need(/409/.test(e.message), e.message),
    );
    need(!(await waiting()).length, "the ask is still waiting");
    return refusedWith(id, /request was withdrawn\. Reason: The service was disconnected/, before, "void");
  });
}
