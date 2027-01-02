import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { realSys } from "./real-sys.js";
import { TOO_LONG } from "./sys.js";

const dir = mkdtempSync(path.join(tmpdir(), "wfh-mkdir-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("making a folder", () => {
  it("sets the mode of one that is there already, and leaves the folder above alone", () => {
    const above = path.join(dir, "above");
    mkdirSync(path.join(above, "own"), { recursive: true });
    chmodSync(above, 0o775);
    chmodSync(path.join(above, "own"), 0o777);
    realSys.mkdir(path.join(above, "own"), 0o700);
    expect(statSync(path.join(above, "own")).mode & 0o7777).toBe(0o700);
    expect(statSync(above).mode & 0o7777).toBe(0o775);
  });
});

describe("asking a socket as root", () => {
  it("tells apart an answer, a listener that hangs up, and nobody there", async () => {
    const file = path.join(dir, "s");
    mkdirSync(dir, { recursive: true });
    let mute = false;
    const server = net.createServer((c) => (mute ? c.destroy() : c.on("data", () => c.write("pong\n"))));
    await new Promise<void>((done) => server.listen(file, done));
    onTestFinished(() => void server.close());
    expect(await realSys.socket(file, "ping")).toBe("pong");
    mute = true;
    expect(await realSys.socket(file)).toBe("");
    expect(await realSys.socket(path.join(dir, "none"))).toBeUndefined();
  });
});

describe("a long answer from a socket", () => {
  it("comes back whole up to 4 MiB, and past that is called too long", async () => {
    const file = path.join(dir, "s");
    mkdirSync(dir, { recursive: true });
    const server = net.createServer((c) => {
      c.on("error", () => {});
      c.on("data", (size) => c.write(`${"é".repeat(Number(size))}\n`));
    });
    await new Promise<void>((done) => server.listen(file, done));
    onTestFinished(() => void server.close());
    expect(await realSys.socket(file, "1000000")).toBe("é".repeat(1_000_000));
    expect(await realSys.socket(file, "2100000")).toBe(TOO_LONG);
  });
});
