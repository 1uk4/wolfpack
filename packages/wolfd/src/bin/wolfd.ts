#!/usr/bin/env node
/**
 * wolfd --config <wolf.yaml> [--socket <path> | --port N]
 * Runs ONE wolf serving the /v1 protocol and prints `wolfd: <name> serving <url>` (http://127.0.0.1:N or unix:<path>).
 * Listener precedence: --socket > --port > serve.port (explicit TCP in wolf.yaml) > serve.socket (config value or
 * its default ~/.wolfpack/run/<name>.sock). serve.socket always resolves, so the final fallback is always a socket.
 */
import { writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadWolfConfig } from "@wolfpack/engine";
import { installCrashGuard } from "@wolfpack/engine/crash-guard";
import { checkImage } from "@wolfpack/engine/tools";
import { SIGN_IN_PIPE_ENV, SIGN_IN_SAVED, SIGN_IN_SAVING } from "@wolfpack/protocol";
import { usage } from "../wolfd/adapters/usage.js";
import { isSupervised, startWolf } from "../wolfd/run.js";

const USAGE = "usage: wolfd --config <wolf.yaml> [--socket <path> | --port N]";
const guard = installCrashGuard(process, "wolfd");
for (const stream of [process.stdout, process.stderr])
  stream.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE") throw e;
  });

const supervisorPipe = process.env[SIGN_IN_PIPE_ENV] === "3";
delete process.env[SIGN_IN_PIPE_ENV];
function report(byte: string): void {
  if (!supervisorPipe) return;
  try {
    writeSync(3, byte);
  } catch {
    return;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      config: { type: "string", short: "c" },
      port: { type: "string", short: "p" },
      socket: { type: "string", short: "s" },
      help: { type: "boolean", short: "h" },
      "check-image": { type: "string" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  // Release checks only (scripts/install/check-image-read.mjs): resize one image as the read tool would, then exit.
  if (values["check-image"]) {
    console.log(`wolfd: image ${await checkImage(values["check-image"])}`);
    return;
  }
  if (!values.config) {
    console.error(USAGE);
    process.exit(2);
  }
  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`wolfd: invalid --port ${values.port}`);
      process.exit(2);
    }
  }
  let socket = values.socket;
  if (socket === undefined && port === undefined) {
    const { config } = loadWolfConfig(values.config);
    if (config.serve.port === undefined) socket = config.serve.socket;
  }
  // Restart = a graceful close, then a non-zero exit: workerd's supervisor restarts on any exit, systemd's Restart=on-failure only on non-zero.
  const restart = isSupervised()
    ? () => {
        const cut = (after: string) => {
          console.error(`[wolfd] close did not finish in ${after}; exiting 75 anyway`);
          process.exit(75);
        };
        const force = setTimeout(() => {
          if (!wolf.renewing?.()) cut("10s");
          setTimeout(cut, 5_000, "15s").unref();
          void wolf.renewalsSaved?.().then(() => setTimeout(cut, 1_000, "10s, once the sign-in was saved").unref());
        }, 10_000);
        force.unref();
        void close().finally(() => process.exit(75));
      }
    : undefined;
  const close = (): Promise<unknown> => {
    const closing = wolf.close();
    if (!wolf.renewing?.()) return closing;
    report(SIGN_IN_SAVING);
    return Promise.all([closing, wolf.renewalsSaved?.().then(() => report(SIGN_IN_SAVED))]);
  };
  const priceOverride = usage().priceOverrideFromEnv(process.env, (l) => console.error(`[wolfd] ${l}`));
  const wolf = await startWolf({
    configPath: values.config,
    port: socket ? undefined : port,
    socket,
    log: (l) => console.error(`[wolfd] ${l}`),
    usageLedgerDir: usage().defaultLedgerDir(),
    ...(priceOverride ? { usagePriceOverride: priceOverride } : {}),
    ...(restart ? { restart } : {}),
  });
  guard.markStarted();
  console.log(`wolfd: ${wolf.config.identity.name} serving ${wolf.url}`);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    close().finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  console.error(`wolfd: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
