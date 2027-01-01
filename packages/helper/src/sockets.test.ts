import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { listen } from "./sockets.js";

it("does not run queued lines once their connection is gone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wfh-sock-"));
  const path = join(dir, "s");
  const seen: unknown[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await listen(path, {
    maxLine: 100,
    handle: async (message) => {
      seen.push(message);
      await gate;
      return { ok: true };
    },
  });
  const c = net.connect(path, () => c.write("1\n2\n3\n"));
  await vi.waitFor(() => expect(seen).toEqual([1]));
  c.destroy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(seen).toEqual([1]);
  rmSync(dir, { recursive: true, force: true });
});

it("bounds the lines waiting for an answer over all connections of a socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wfh-sock-"));
  const path = join(dir, "s");
  const seen: unknown[] = [];
  await listen(path, { maxLine: 100, maxHeldBytes: 10, handle: (message) => (seen.push(message), new Promise(() => {})) });
  const first = net.connect(path, () => first.write("11111111\n"));
  await vi.waitFor(() => expect(seen).toEqual([11111111]));
  const second = net.connect(path, () => second.write("22222222\n"));
  const answer = await new Promise((resolve) => second.once("data", (data) => resolve(JSON.parse(data.toString()))));
  expect(answer).toEqual({ ok: false, error: "too many requests" });
  first.destroy();
  rmSync(dir, { recursive: true, force: true });
});

it("closes a client that leaves replies unread, though it sends a byte now and then", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wfh-sock-"));
  const path = join(dir, "s");
  const reply = { ok: true as const, big: "x".repeat(4 * 1024 * 1024) };
  await listen(path, {
    maxLine: 100,
    unreadMs: 100,
    handle: async () => reply,
  });
  const c = net.connect(path, () => c.write("1\n"));
  c.on("error", () => {});
  c.pause();
  let closed = false;
  c.on("close", () => (closed = true));
  const trickle = setInterval(() => c.write(" "), 20);
  // A paused socket does not see its end, so the write after it fails instead.
  await vi.waitFor(() => expect(closed).toBe(true), { timeout: 1000 });
  clearInterval(trickle);
  c.destroy();
  rmSync(dir, { recursive: true, force: true });
});

it("bounds the unread reply bytes over all connections of a socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wfh-sock-"));
  const path = join(dir, "s");
  const reply = { ok: true as const, big: "x".repeat(4 * 1024 * 1024) };
  let answered = 0;
  await listen(path, {
    maxLine: 100,
    maxUnreadBytes: 1024 * 1024,
    handle: async () => (answered++, reply),
  });
  const first = net.connect(path, () => first.write("1\n"));
  first.pause();
  await vi.waitFor(() => expect(answered).toBe(1));
  const second = net.connect(path, () => second.write("2\n"));
  let got = 0;
  second.on("data", (data) => (got += data.length));
  await new Promise((resolve) => second.on("close", resolve));
  expect(got).toBe(0);
  first.destroy();
  rmSync(dir, { recursive: true, force: true });
}, 2000);
