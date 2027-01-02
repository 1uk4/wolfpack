import { realpathSync } from "node:fs";
import net from "node:net";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { readArgs, USAGE } from "./args.js";
import { enrol, install, status, uninstall, update } from "./commands.js";
import { realSys } from "./real-sys.js";
import { requireRootOnly } from "./source.js";
import { Refusal, type Talk } from "./sys.js";

function probe(socket: net.Socket, ask?: string): void {
  const fail = () => process.exit(1);
  socket.setTimeout(10_000, fail);
  socket.on("error", fail);
  socket.on("connect", () => (ask ? socket.write(`${ask}\n`) : process.exit(0)));
  socket.once("data", (data) => {
    const reply = JSON.parse(data.toString()) as { ok?: boolean; ready?: boolean };
    process.exit(reply.ok && reply.ready ? 0 : 1);
  });
}

function talk(): Talk {
  const reader = createInterface({ input: process.stdin, terminal: false });
  const lines = reader[Symbol.asyncIterator]();
  return {
    say: (line) => console.log(line),
    async ask(question) {
      process.stdout.write(`${question} `);
      const next = await lines.next();
      return next.done ? "" : next.value;
    },
  };
}

async function main(argv: string[]): Promise<void> {
  const [first, ...rest] = argv;
  if (first === "probe") return probe(net.connect(rest[0]!), JSON.stringify({ op: "status" }));
  if (first === "connect") return probe(net.connect(Number(rest[1]), rest[0]!));
  process.umask(0o022);
  const { command, values } = readArgs(argv);
  const script = realpathSync(process.argv[1]!);
  if (realSys.platform === "linux" && realSys.uid === 0) {
    requireRootOnly(realSys, script);
    requireRootOnly(realSys, realpathSync(process.execPath));
  }
  const from = values.from && resolve(values.from);
  const io = talk();
  if (command === "install") await install(realSys, io, from ?? dirname(script));
  else if (command === "update") await update(realSys, io, { from, changeWolves: values["change-wolves"] });
  else if (command === "rollback") await update(realSys, io, { rollback: { to: values.to } });
  else if (command === "enrol") await enrol(realSys, io);
  else if (command === "status") await status(realSys, io);
  else if (command === "uninstall") await uninstall(realSys, io, { keepState: values["keep-state"] });
  else throw new Refusal(USAGE);
}

try {
  await main(process.argv.slice(2));
  process.stdin.destroy();
} catch (error) {
  console.error(
    error instanceof Refusal
      ? error.message
      : `Something failed unexpectedly (${error instanceof Error ? error.message : "unknown"}). Run the same command again; it continues safely.`,
  );
  process.exit(1);
}
