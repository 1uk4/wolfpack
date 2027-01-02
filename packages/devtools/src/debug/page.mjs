import fs from "node:fs";
import path from "node:path";
import { renderReport } from "../../../debug/dist/index.js";
import { createDebugCollector } from "../preview/runtime-preview-debug.mjs";
import { createSlotProxy } from "../preview/runtime-preview-slot-proxy.mjs";
import { filesOf } from "./rules.mjs";

export async function servePage(paths) {
  if (!paths.length) throw new Error("page needs run files or folders");
  const saved = () => paths.flatMap(filesOf).map((file) => fs.readFileSync(file, "utf8"));
  const debug = createDebugCollector({ render: renderReport, saved });
  const server = createSlotProxy({ staticDir: path.join(import.meta.dirname, "no-console"), hub: { url: "http://127.0.0.1:1" }, debug });
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  return `http://127.0.0.1:${server.address().port}`;
}
