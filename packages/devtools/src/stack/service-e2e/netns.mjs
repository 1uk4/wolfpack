import { execFileSync, spawn } from "node:child_process";
import { readlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sandboxArgs } from "./sandbox.mjs";

const cfg = JSON.parse(process.env.E2E_CFG);
const here = (file) => fileURLToPath(new URL(file, import.meta.url));
const ip = (...args) => execFileSync("ip", args);
const netOf = (pid) => readlinkSync(`/proc/${pid}/ns/net`);
const exitWith = (c) => {
  c.on("exit", (code) => process.exit(code ?? 1));
  return c;
};
process.stdin.on("end", () => process.exit(1)).resume();

ip("link", "set", "lo", "up");
const service = exitWith(spawn("unshare", ["--net", process.execPath, cfg.service ?? here("./fake-mcp.mjs")], { stdio: "inherit" }));
while (netOf(service.pid) === netOf("self")) await new Promise((r) => setTimeout(r, 20));
ip("link", "add", "wolf0", "type", "veth", "peer", "name", "svc0");
ip("link", "set", "svc0", "netns", String(service.pid));
ip("addr", "add", "10.77.0.1/30", "dev", "wolf0");
ip("link", "set", "wolf0", "up");
for (const args of [
  ["link", "set", "lo", "up"],
  ["addr", "add", "10.77.0.2/30", "dev", "svc0"],
  ["link", "set", "svc0", "up"],
])
  execFileSync("nsenter", ["-t", String(service.pid), "-n", "ip", ...args]);

exitWith(spawn("bwrap", [...sandboxArgs(cfg), process.execPath, here("./machine.mjs")], { stdio: "inherit" }));
