import { accessSync, constants, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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

function respond(context) {
  const at = context.messages.findLastIndex((m) => m.role === "user");
  const asked = /^!probe (.+)$/m.exec(textOf(context.messages[at]));
  if (asked) return fauxAssistantMessage(JSON.stringify(probe(JSON.parse(asked[1]))));
  const line = /^!calls (.+)$/m.exec(textOf(context.messages[at]));
  if (!line) return fauxAssistantMessage("noted (scripted model: send a `!calls [[tool,args]]` line)");
  const calls = JSON.parse(line[1]);
  const results = context.messages.slice(at + 1).filter((m) => m.role === "toolResult");
  const next = calls[results.length];
  if (next) return fauxAssistantMessage([fauxToolCall(next[0], next[1])], { stopReason: "toolUse" });
  return fauxAssistantMessage(results.map((r, i) => `[step ${i + 1}] ${textOf(r)}`).join("\n"));
}

const wolf = await startTestWolf({
  root,
  name: basename(root),
  script: Array.from({ length: 500 }, () => respond),
  yaml: `serve:\n  socket: ${join(root, "wolfd.sock")}\n`,
  env: { WORK_ENDPOINT: process.env.WORK_ENDPOINT, WORK_TOKEN: process.env.WORK_TOKEN },
  log: (line) => console.log(line),
});
console.log(`wolfd: serving ${wolf.url}`);
process.on("SIGTERM", () => void wolf.stop().finally(() => process.exit(0)));
