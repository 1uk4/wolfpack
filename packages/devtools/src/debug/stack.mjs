import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDebugCollector } from "../preview/runtime-preview-debug.mjs";
import { createSlotProxy } from "../preview/runtime-preview-slot-proxy.mjs";
import { buildData } from "./data/build.mjs";
import { freePort, startStack } from "../stack/service-e2e/stack.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

export async function startDebugStack({ build, tokensPerSecond, recording, size }) {
  const { parseRecord } = await import(pathToFileURL(path.join(ROOT, "packages/debug/dist/index.js")).href);
  const { startRecording } = await import(pathToFileURL(path.join(ROOT, "packages/devtools/dist/debug/recorder/start.js")).href);
  let idLog;
  let wolfLog;
  let dataSize = null;
  let record;
  const stack = await startStack({
    keys: [],
    wolves: ["w1"],
    prepare: (dir) => {
      idLog = `${dir}/wolves/w1/submit-ids.log`;
      wolfLog = `${dir}/wolves/w1/debug-records.jsonl`;
      if (size) fs.writeFileSync(`${dir}/wolves/w1/unthrottled`, "");
      const debugLog = recording ? ["--debug-log", wolfLog] : [];
      return { wolfArgs: ["--id-log", idLog, ...debugLog, ...(tokensPerSecond ? ["--tokens-per-second", String(tokensPerSecond)] : [])] };
    },
    serveConsole: async ({ hubUrl, dir }) => {
      const header = () => ({ commit: build.commit, dirty: build.dirty, build: build.build, conditions: ["throwaway-hub", "scripted-model"], dataSize });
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
      // Called once the made-up data is in: building it is not part of the run.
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
      data = await buildData(stack, size);
      dataSize = data.dataSize;
      // The run starts from a freshly started wolf that holds the history and streams at the asked speed.
      fs.rmSync(`${stack.dir}/wolves/w1/unthrottled`);
      await stack.restartWolfd("w1");
    }
    record();
  } catch (e) {
    await stack.stop();
    throw e;
  }
  const submittedIds = () => (fs.existsSync(idLog) ? fs.readFileSync(idLog, "utf8").split("\n").filter(Boolean) : []);
  return { ...stack, submittedIds, data };
}
