import { existsSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { startWolf } from "../run.js";

const configPath = process.argv[process.argv.indexOf("--config") + 1]!;

const park = defineExtension({
  name: "test-park",
  hooks: [
    hook(ToolTask, {
      beforeTool: async (call, _api, context) => {
        const name = /parked:(\w+)/.exec(String((call.arguments as { command?: unknown }).command ?? ""))?.[1];
        if (!name) return undefined;
        writeFileSync(join(process.env.HOME!, "work", `${name}.parked`), "");
        while (!existsSync(join(process.env.HOME!, "work", name))) {
          context.abortSignal?.throwIfAborted();
          await new Promise((r) => setTimeout(r, 20));
        }
        return undefined;
      },
    }),
  ],
});

const wolf = await startWolf({ configPath, port: 0, extraExtensions: [park] });

const control = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const drain = wolf.engine.drain;
  if (req.method === "PUT") drain.start(JSON.parse(raw));
  if (req.method === "DELETE") drain.cancel();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(drain.status()));
});
await new Promise<void>((done) => control.listen(0, "127.0.0.1", done));
writeFileSync(join(process.env.HOME!, "drain-url"), `http://127.0.0.1:${(control.address() as { port: number }).port}`);

process.once("SIGTERM", () => {
  control.closeAllConnections();
  control.close();
  void wolf.close().finally(() => process.exit(0));
});
console.log(`wolfd: ${wolf.config.identity.name} serving ${wolf.url}`);
