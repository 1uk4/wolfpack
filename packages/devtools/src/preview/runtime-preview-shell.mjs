/**
 * The preview console's process under launchd (com.wolfpack.preview-console): the static console shell on one port, with /v1 and /healthz sent to the hub.
 *   node runtime-preview-shell.mjs static <port> <exportDir>          serve a built export (apps/console/static-shell/out)
 *   node runtime-preview-shell.mjs dev <port> <appDir> <nextBin>      `next dev static-shell` (hot reload) on a free internal port, fronted on <port>
 * Hub: WOLFPACK_HUB_URL, else WOLFPACK_API_URL (this Mac's workerd). Node builtins only.
 */
import { spawn } from "node:child_process";
import net from "node:net";
import { createSlotProxy } from "./runtime-preview-slot-proxy.mjs";

const [mode, port, a, b] = process.argv.slice(2);
const hub = { url: process.env.WOLFPACK_HUB_URL || process.env.WOLFPACK_API_URL || "http://127.0.0.1:7141", token: process.env.WOLFPACK_HUB_TOKEN };
if (mode === "static") {
  createSlotProxy({ staticDir: a, hub }).listen(Number(port), "127.0.0.1");
} else if (mode === "dev") {
  const inner = await new Promise((ok) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
  const child = spawn(process.execPath, [b, "dev", "static-shell", "--hostname", "127.0.0.1", "--port", String(inner)], {
    cwd: a,
    stdio: "inherit",
    env: process.env,
  });
  child.on("exit", (c) => process.exit(c ?? 1));
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  createSlotProxy({ ui: { host: "127.0.0.1", port: inner }, hub }).listen(Number(port), "127.0.0.1");
} else {
  console.error("usage: runtime-preview-shell.mjs static|dev ...");
  process.exit(2);
}
