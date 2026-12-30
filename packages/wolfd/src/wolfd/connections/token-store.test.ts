import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StoredSignIn } from "@wolfpack/gateway";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSignInStore } from "./token-store.js";

const NO_SUCH_PID = 2 ** 22 + 100;
const SECRET = "secret-value-0001";

const signIn: StoredSignIn = {
  session: { issuer: "https://id.example", tokenEndpoint: "https://id.example/token", client: { id: "c", secret: SECRET, authMethod: "client_secret_post" } },
  tokens: { accessToken: `access-${SECRET}`, refreshToken: `refresh-${SECRET}`, expiresAtMs: 1 },
  savedAtMs: 1,
};

let den = "";
beforeEach(() => void (den = mkdtempSync(join(tmpdir(), "sign-ins-"))));
afterEach(() => rmSync(den, { recursive: true, force: true }));

const dir = () => join(den, "connections", "tokens");
const file = () => join(dir(), "cn-a.json");
const store = (waitMs = 2000, staleMs = 60_000) => createSignInStore(den, { waitMs, staleMs });
const save = () => store().locked("cn-a", (entry) => entry.write(signIn));
const leaveLock = (pid: number, ageMs = 0) => {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  chmodSync(join(den, "connections"), 0o700);
  const lock = join(dir(), "cn-a.lock.1");
  writeFileSync(lock, JSON.stringify({ pid, nonce: "other" }), { mode: 0o600 });
  const then = new Date(Date.now() - ageMs);
  utimesSync(lock, then, then);
};
const failure = (p: Promise<unknown>) =>
  p.then(
    () => expect.unreachable("it succeeded"),
    (e: Error) => {
      expect(`${e.message} ${e.stack} ${String(e.cause)}`).not.toContain(SECRET);
      return e.message;
    },
  );

describe("the sign-in store", () => {
  it("keeps a sign-in in a private file and deletes it", async () => {
    await save();
    expect(await store().read("cn-a")).toEqual(signIn);
    expect([statSync(dir()).mode & 0o777, statSync(file()).mode & 0o777]).toEqual([0o700, 0o600]);
    await store().locked("cn-a", (entry) => entry.delete());
    expect([await store().read("cn-a"), existsSync(file())]).toEqual([undefined, false]);
  });

  it.each([
    ["open to others", () => chmodSync(file(), 0o640), "open to other users"],
    ["a link", () => (rmSync(file()), writeFileSync(join(den, "x"), "{}", { mode: 0o600 }), symlinkSync(join(den, "x"), file())), "cannot be opened"],
    ["cut off", () => writeFileSync(file(), `{"tokens":"${SECRET}`), "not readable JSON"],
    ["another shape", () => writeFileSync(file(), JSON.stringify({ tokens: SECRET })), "unexpected shape"],
  ])("refuses a record that is %s, without quoting it", async (_, spoil, message) => {
    await save();
    spoil();
    expect(await failure(store().read("cn-a"))).toContain(message);
  });

  it("refuses a connection id that is not one", async () => {
    await failure(store().read("../cn-a"));
    await failure(store().locked("../cn-a", async () => {}));
  });

  it("lets one holder in at a time, also after a lock was abandoned", async () => {
    leaveLock(NO_SUCH_PID);
    let inside = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        store().locked("cn-a", async () => {
          most = Math.max(most, ++inside);
          await new Promise((done) => setTimeout(done, 5));
          inside--;
        }),
      ),
    );
    expect(most).toBe(1);
  });

  it("waits only so long for a live holder", async () => {
    leaveLock(process.pid);
    expect(await failure(store(100).locked("cn-a", async () => {}))).toContain("locked by another process");
  });

  it("takes over a lock that is too old, and the holder that lost it can no longer change anything", async () => {
    await save();
    let takenOver = () => {};
    const waited = new Promise<void>((done) => (takenOver = done));
    let holding = () => {};
    const held = new Promise<void>((done) => (holding = done));
    const slow = store().locked("cn-a", async (entry) => {
      holding();
      await waited;
      return [await failure(entry.write({ ...signIn, savedAtMs: 2 })), await failure(entry.delete())];
    });
    await held;
    await new Promise((done) => setTimeout(done, 60));
    await store(2000, 30).locked("cn-a", (entry) => entry.write({ ...signIn, savedAtMs: 3 }));
    takenOver();
    for (const message of await slow) expect(message).toContain("lock was lost");
    expect((await store().read("cn-a"))?.savedAtMs).toBe(3);
  });
});
