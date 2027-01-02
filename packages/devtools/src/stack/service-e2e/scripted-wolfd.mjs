import { subscribe } from "node:diagnostics_channel";
import { lookup } from "node:dns/promises";
import { accessSync, appendFileSync, constants, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { basename, dirname, join } from "node:path";
import { systemNetwork } from "../../../../gateway/dist/network.js";
import { fauxAssistantMessage, fauxToolCall } from "../../../../wolfd/dist/wolfd/testing/scripted-model.js";
import { startTestWolf } from "../../../../wolfd/dist/wolfd/testing/test-wolf.js";

const root = dirname(process.argv[process.argv.indexOf("--config") + 1]);
const textOf = (m) => (typeof m.content === "string" ? m.content : m.content.map((p) => p.text ?? "").join(""));

const attempt = (run) => {
  try {
    return run();
  } catch (e) {
    return e.code;
  }
};

const probe = ({ list, write, marker }) => ({
  list: list.map((path) => attempt(() => readdirSync(path))),
  write: write.map((path) => attempt(() => (accessSync(dirname(path), constants.R_OK), writeFileSync(path, "probe", { flag: "a" }), "written"))),
  processes: readdirSync("/proc").filter((pid) => /^\d+$/.test(pid) && String(attempt(() => readFileSync(`/proc/${pid}/cmdline`, "utf8"))).includes(marker))
    .length,
});

const reaches = (host, port) =>
  new Promise((done) => {
    const socket = connect({ host, port, timeout: 3000 });
    const end = (answer) => (socket.destroy(), done(answer));
    socket.on("connect", () => end("connected"));
    socket.on("error", (e) => end(e.code));
    socket.on("timeout", () => end("timeout"));
  });

const netProbe = async ({ addresses, names }) => ({
  direct: await Promise.all(addresses.map(([host, port]) => reaches(host, port))),
  lookup: await Promise.all(
    names.map((name) =>
      lookup(name).then(
        (a) => `resolved ${a.address}`,
        (e) => e.code,
      ),
    ),
  ),
  routes: readFileSync("/proc/net/route", "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"))
    .map(([name, to, via]) => `${name} ${to} via ${via}`),
});

function fakeGoogle(caFile) {
  const hosts = new Set(["accounts.google.com", "oauth2.googleapis.com", "gmail.googleapis.com", "www.googleapis.com"]);
  return {
    ...systemNetwork,
    resolve: async (name) => {
      if (!hosts.has(name)) throw new Error(`no such name in this test: ${name}`);
      return [{ address: "8.8.8.8", family: 4 }];
    },
    dial: () => "10.77.0.2",
    ca: readFileSync(caFile, "utf8"),
  };
}
const caAt = process.argv.indexOf("--fake-google-ca");

const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
const idLog = flag("--id-log");
if (idLog)
  subscribe("http.server.request.start", ({ request }) => {
    const id = request.headers["idempotency-key"];
    if (request.url?.endsWith("/submit") && /^[A-Za-z0-9_.:-]{1,128}$/.test(id ?? "")) appendFileSync(idLog, `${id}\n`);
  });

function respond(context) {
  const at = context.messages.findLastIndex((m) => m.role === "user");
  const asked = /^!probe (.+)$/m.exec(textOf(context.messages[at]));
  if (asked) return fauxAssistantMessage(JSON.stringify(probe(JSON.parse(asked[1]))));
  const net = /^!net (.+)$/m.exec(textOf(context.messages[at]));
  if (net) return netProbe(JSON.parse(net[1])).then((r) => fauxAssistantMessage(JSON.stringify(r)));
  const say = /^!say (\d{1,6}) ([a-z][a-z0-9]{0,15})$/m.exec(textOf(context.messages[at]));
  if (say) return fauxAssistantMessage(Array.from({ length: Number(say[1]) }, (_, i) => `${say[2]}-${i + 1}`).join(" "));
  const line = /^!calls (.+)$/m.exec(textOf(context.messages[at]));
  if (!line) return fauxAssistantMessage("noted (scripted model: send a `!calls [[tool,args]]` line)");
  const calls = JSON.parse(line[1]);
  const results = context.messages.slice(at + 1).filter((m) => m.role === "toolResult");
  const next = calls[results.length];
  if (next) return fauxAssistantMessage([fauxToolCall(next[0], next[1])], { stopReason: "toolUse" });
  return fauxAssistantMessage(results.map((r, i) => `[step ${i + 1}] ${textOf(r)}`).join("\n"));
}

const debugLog = flag("--debug-log");
if (debugLog) {
  const { startRecording } = await import("../../../dist/debug/recorder/start.js");
  const { wolfProbes } = await import("../../../dist/debug/recorder/probes/index.js");
  startRecording({ src: "wolf", probes: wolfProbes, write: (batch) => appendFileSync(debugLog, batch.map((r) => `${JSON.stringify(r)}\n`).join("")) });
}

// While this file is there the model is not slowed down: the debug stack writes it to build history quickly.
const unthrottled = existsSync(join(root, "unthrottled"));

const wolf = await startTestWolf({
  root,
  name: basename(root),
  script: Array.from({ length: 100_000 }, () => respond),
  tokensPerSecond: unthrottled ? undefined : Number(flag("--tokens-per-second")) || undefined,
  yaml: `serve:\n  socket: ${join(root, "wolfd.sock")}\n`,
  env: { WORK_ENDPOINT: process.env.WORK_ENDPOINT, WORK_TOKEN: process.env.WORK_TOKEN },
  log: (line) => console.log(line),
  ...(caAt < 0 ? {} : { serviceNetwork: fakeGoogle(process.argv[caAt + 1]) }),
});
console.log(`wolfd: serving ${wolf.url}`);
process.on("SIGTERM", () => void wolf.stop().finally(() => process.exit(0)));
