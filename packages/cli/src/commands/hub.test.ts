import { describe, expect, it } from "vitest";
import type { ServiceBackend } from "../core/hub-service.js";
import { hubService } from "./hub.js";

const backend = (status: "running" | "stopped"): ServiceBackend => ({
  name: "systemd",
  install: () => {},
  start: () => {},
  stop: () => {},
  status: () => status,
  logs: () => ({ cmd: "true", args: [] }),
  uninstall: () => {},
});

describe("hub service under --json", () => {
  it("status writes one JSON value and keeps the exit code", async () => {
    const out: string[] = [];
    const code = await hubService({ json: true, yes: false }, "status", {}, backend("stopped"), (s) => out.push(s));
    expect(code).toBe(1);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!)).toEqual({ status: "stopped" });
  });

  it("start writes one JSON value; human mode keeps its text", async () => {
    const out: string[] = [];
    await hubService({ json: true, yes: false }, "start", {}, backend("running"), (s) => out.push(s));
    expect(JSON.parse(out.join(""))).toEqual({ action: "start", ok: true });
    const human: string[] = [];
    await hubService({ json: false, yes: false }, "start", {}, backend("running"), (s) => human.push(s));
    expect(human.join("")).toBe("hub service started\n");
  });

  it("logs is a stream and is rejected under --json", async () => {
    await expect(hubService({ json: true, yes: false }, "logs", {}, backend("running"), () => {})).rejects.toMatchObject({ name: "UsageError" });
  });
});
