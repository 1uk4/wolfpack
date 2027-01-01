import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPushFiles } from "../../ports/push-files.js";
import { createPushStore } from "./store.js";

const dirs: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-push-"));
  dirs.push(d);
  return join(d, "push");
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const sub = {
  endpoint: "https://web.push.apple.com/a",
  p256dh: "p",
  auth: "a",
};

describe("push store", () => {
  it("keeps its key and subscriptions across a restart, in owner-only files", async () => {
    const d = dir();
    const first = await createPushStore(createPushFiles(d), () => {});
    const { publicKey } = await first.keys();
    await first.subscribe("t1", sub, 0);
    const second = await createPushStore(createPushFiles(d), () => {});
    expect((await second.keys()).publicKey).toBe(publicKey);
    expect(second.state().subs.map((s) => s.tokenId)).toEqual(["t1"]);
    expect([d, join(d, "vapid.json"), join(d, "state.json")].map((p) => statSync(p).mode & 0o777)).toEqual([0o700, 0o600, 0o600]);
  });

  it("keeps corrupt files aside, starts empty with a new key and logs neither file's content", async () => {
    const d = dir();
    mkdirSync(d);
    writeFileSync(join(d, "vapid.json"), '{"secret-looking');
    writeFileSync(join(d, "state.json"), '{"secret-looking');
    const logs: string[] = [];
    const store = await createPushStore(createPushFiles(d), (m) => logs.push(m));
    expect(store.state().subs).toEqual([]);
    expect((await store.keys()).publicKey).toHaveLength(87);
    await store.subscribe("t1", sub, 0);
    const aside = readdirSync(d).filter((f) => f.includes(".corrupt-"));
    expect(aside.map((f) => readFileSync(join(d, f), "utf8"))).toEqual(['{"secret-looking', '{"secret-looking']);
    expect(logs).toHaveLength(2);
    expect(logs.join()).not.toContain("secret-looking");
  });

  it.each(["state.json", "vapid.json"])("leaves a %s from a newer version untouched and stays off", async (name) => {
    const d = dir();
    mkdirSync(d);
    writeFileSync(join(d, name), '{"v":2}');
    const store = await createPushStore(createPushFiles(d), () => {});
    await expect(store.keys()).rejects.toMatchObject({
      code: "not_configured",
    });
    await expect(store.subscribe("t1", sub, 0)).rejects.toThrow("push is off");
    expect(readdirSync(d)).toEqual([name]);
    expect(readFileSync(join(d, name), "utf8")).toBe('{"v":2}');
  });

  it("never writes over a state file it could not read", async () => {
    const written: string[] = [];
    const logs: string[] = [];
    const store = await createPushStore(
      {
        read: async (name) => {
          if (name === "state.json") throw Object.assign(new Error("secret-looking"), { code: "EIO" });
          return undefined;
        },
        write: async (name) => void written.push(name),
        setAside: async () => {},
      },
      (m) => logs.push(m),
    );
    await expect(store.subscribe("t1", sub, 0)).rejects.toThrow("push is off");
    await expect(store.keys()).rejects.toThrow("push is off");
    expect(written).toEqual([]);
    expect(logs.join()).not.toContain("secret-looking");
  });

  it("leaves the subscriptions as they were when saving fails", async () => {
    let fail = false;
    const store = await createPushStore(
      {
        read: async () => undefined,
        write: async () => {
          if (fail) throw new Error("disk full");
        },
        setAside: async () => {},
      },
      () => {},
    );
    await store.subscribe("t1", sub, 0);
    fail = true;
    await expect(store.remove("t1")).rejects.toThrow("disk full");
    expect(store.state().subs).toHaveLength(1);
  });

  it("holds one subscription per endpoint and no more than 64", async () => {
    const store = await createPushStore(
      {
        read: async () => undefined,
        write: async () => {},
        setAside: async () => {},
      },
      () => {},
    );
    await store.subscribe("t1", sub, 0);
    await store.subscribe("t2", sub, 0);
    expect(store.state().subs.map((s) => s.tokenId)).toEqual(["t2"]);
    for (let i = 0; i < 63; i++) await store.subscribe(`n${i}`, { ...sub, endpoint: `${sub.endpoint}${i}` }, 0);
    expect(await store.subscribe("over", { ...sub, endpoint: `${sub.endpoint}-over` }, 0)).toBe(false);
  });
});
