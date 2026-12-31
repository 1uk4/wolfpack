// A real wolfd with a scripted model, spawned by workerd in place of the wolfd bin: `node scripted-wolfd.mjs --config <wolf.yaml> --port 0`.
// The model obeys a line in the latest user message: `!call {json}` calls message_wolf with those arguments; `!hold <file>` keeps the turn
// running until <file> exists, then makes a tool call, so a steered message would land before the turn's last reply.
import { existsSync, rmSync } from "node:fs";
import { ServerResponse } from "node:http";
import { basename, dirname, join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "../../../wolfd/dist/wolfd/testing/scripted-model.js";
import { startTestWolf } from "../../../wolfd/dist/wolfd/testing/test-wolf.js";

const root = dirname(process.argv[process.argv.indexOf("--config") + 1]);
const textOf = (m) => (typeof m.content === "string" ? m.content : m.content.map((p) => p.text ?? "").join(""));
const callMessageWolf = (args) => fauxAssistantMessage([fauxToolCall("message_wolf", args)], { stopReason: "toolUse" });

async function respond(context, options) {
  const last = context.messages.at(-1);
  if (last.role !== "user") {
    const asked = context.messages.findLast((m) => m.role === "user");
    return fauxAssistantMessage(/^!hold /m.test(textOf(asked)) ? "released" : "done");
  }
  const text = textOf(last);
  const call = /^!call (.+)$/m.exec(text);
  if (call) return callMessageWolf(JSON.parse(call[1]));
  const hold = /^!hold (.+)$/m.exec(text);
  if (!hold) return fauxAssistantMessage("noted");
  while (!existsSync(hold[1]) && !options?.signal?.aborted) await new Promise((r) => setTimeout(r, 20));
  return callMessageWolf({});
}

const end = ServerResponse.prototype.end;
const dieOnSend = join(root, "die-on-send");
ServerResponse.prototype.end = function (...args) {
  if (this.req.url?.endsWith("/send") && existsSync(dieOnSend)) {
    rmSync(dieOnSend);
    process.kill(process.pid, "SIGKILL");
  }
  return end.apply(this, args);
};

while (existsSync(join(root, "down")) && process.ppid !== 1) await new Promise((r) => setTimeout(r, 20));

const wolf = await startTestWolf({
  root,
  name: basename(root),
  script: Array.from({ length: 200 }, () => respond),
  yaml: `serve:\n  socket: ${join(root, "wolfd.sock")}\n`,
  env: { WORK_ENDPOINT: process.env.WORK_ENDPOINT, WORK_TOKEN: process.env.WORK_TOKEN },
});
console.log(`wolfd: serving ${wolf.url}`);
process.on("SIGTERM", () => void wolf.stop().finally(() => process.exit(0)));
