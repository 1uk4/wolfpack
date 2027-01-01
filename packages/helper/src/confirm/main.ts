import { randomInt } from "node:crypto";
import { realpathSync } from "node:fs";
import net from "node:net";
import { CONFIRM_SOCKET } from "../install/layout.js";
import { realSys } from "../install/real-sys.js";
import { askOn, confirm, isTerminal } from "./commands.js";

try {
  process.exitCode = await confirm(process.argv.slice(2), {
    sys: realSys,
    script: realpathSync(process.argv[1]!),
    node: realpathSync(process.execPath),
    socket: CONFIRM_SOCKET,
    terminal: isTerminal(process.stdin, process.stdout),
    columns: process.stdout.columns,
    say: (line) => console.log(line),
    ask: (question, ms) => askOn(process.stdin, process.stdout, question, ms),
    now: Date.now,
    randomInt,
    connect: (path) => net.connect(path),
    connectMs: 10_000,
    replyMs: 60_000,
  });
} catch {
  console.error("Something failed unexpectedly. Run list to see what is waiting and in effect.");
  process.exitCode = 1;
}
process.stdin.destroy();
