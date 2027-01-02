import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDebugCollector } from "../preview/runtime-preview-debug.mjs";
import { createSlotProxy } from "../preview/runtime-preview-slot-proxy.mjs";
import { buildData, seedData } from "./data/build.mjs";
import { freePort, startStack } from "../stack/service-e2e/stack.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const QUIET_WAIT = 5 * 60_000;

async function quiet() {
  const until = Date.now() + QUIET_WAIT;
  while (os.loadavg()[0] >= os.availableParallelism() / 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 2000));
}

export async function startDebugStack({ build, tokensPerSecond, recording, size, conditions = [], settle = false }) {
  const { parseRecord } = await import(pathToFileURL(path.join(ROOT, "packages/debug/dist/index.js")).href);
  const { startRecording } = await import(pathToFileURL(path.join(ROOT, "packages/devtools/dist/debug/recorder/start.js")).href);
  let idLog;
  let wolfLog;
  let dataSize = null;
  let record;
  let mark = () => {};
  let seconds;
  const stack = await startStack({
    keys: [],
    wolves: ["w1"],
    prepare: async (dir) => {
      idLog = `${dir}/wolves/w1/submit-ids.log`;
      wolfLog = `${dir}/wolves/w1/debug-records.jsonl`;
      if (size) seconds = await seedData(`${dir}/wolves/w1`, size);
      const debugLog = recording ? ["--debug-log", wolfLog] : [];
      return { wolfArgs: ["--id-log", idLog, ...debugLog, ...(tokensPerSecond ? ["--tokens-per-second", String(tokensPerSecond)] : [])] };
    },
    serveConsole: async ({ hubUrl, dir }) => {
      const header = () => ({
        commit: build.commit,
        dirty: build.dirty,
        build: build.build,
        conditions: ["throwaway-hub", "scripted-model", ...conditions],
        dataSize,
      });
      const debug = createDebugCollector({ parse: parseRecord, dir: `${dir}/debug`, header });
      const server = createSlotProxy({ staticDir: build.dir, hub: { url: hubUrl }, debug });
      const port = await freePort();
      await new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));
      let stopRecording = () => {};
      let read = 0;
      const collect = () => {
        const text = fs.existsSync(wolfLog) ? fs.readFileSync(wolfLog) : Buffer.alloc(0);
        const end = text.lastIndexOf(10) + 1;
        if (end <= read) return;
        debug.add(
          text
            .toString("utf8", read, end)
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
        );
        read = end;
      };
      let collecting;
      mark = (fact) => debug.add([{ v: 1, src: "hub", ...fact }]);
      record = () => {
        if (!recording) return;
        read = fs.existsSync(wolfLog) ? fs.statSync(wolfLog).size : 0;
        stopRecording = startRecording({ src: "hub", write: debug.add });
        collecting = setInterval(collect, 250);
      };
      const close = () => (clearInterval(collecting), stopRecording(), new Promise((done) => (server.close(done), server.closeAllConnections())));
      return { url: `http://127.0.0.1:${port}`, close };
    },
  });
  let data;
  try {
    if (size) {
      data = await buildData(stack, size, seconds);
      dataSize = data.dataSize;
    }
    if (settle) await quiet();
    record();
  } catch (e) {
    await stack.stop();
    throw e;
  }
  const submittedIds = () => (fs.existsSync(idLog) ? fs.readFileSync(idLog, "utf8").split("\n").filter(Boolean) : []);
  return { ...stack, submittedIds, data, mark: (fact) => mark(fact) };
}
