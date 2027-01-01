import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineExtension, GenerationTask, hook, ToolTask } from "@earendil-works/pi-durable";
import { startWolf } from "../run.js";

const configPath = process.argv[process.argv.indexOf("--config") + 1]!;

const parkedAt = async (name: string, signal: AbortSignal | undefined) => {
  writeFileSync(join(process.env.HOME!, "work", `${name}.parked`), "");
  while (!existsSync(join(process.env.HOME!, "work", name))) {
    signal?.throwIfAborted();
    await new Promise((r) => setTimeout(r, 20));
  }
};

const park = defineExtension({
  name: "test-park",
  hooks: [
    hook(ToolTask, {
      beforeTool: async (call, _api, context) => {
        const name = /parked:(\w+)/.exec(String((call.arguments as { command?: unknown }).command ?? ""))?.[1];
        if (name) await parkedAt(name, context.abortSignal);
        return undefined;
      },
    }),
    hook(GenerationTask, {
      afterResponse: async (message) => {
        const name = /parkedresponse:(\w+)/.exec(JSON.stringify(message.content))?.[1];
        if (name) await parkedAt(name, undefined);
      },
    }),
  ],
});

const wolf = await startWolf({ configPath, port: 0, extraExtensions: [park] });

process.once("SIGTERM", () => {
  void wolf.close().finally(() => process.exit(0));
});
console.log(`wolfd: ${wolf.config.identity.name} serving ${wolf.url}`);
