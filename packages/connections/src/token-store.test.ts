import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StoredSignIn } from "@wolfpack/gateway";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenStore } from "./den-store.js";
import { createSignInStore } from "./token-store.js";
import { testFolder } from "./__fixtures__/folder.js";

const SECRET = "secret-value-0001";

const signIn: StoredSignIn = {
  session: { issuer: "https://id.example", tokenEndpoint: "https://id.example/token", client: { id: "c", secret: SECRET, authMethod: "client_secret_post" } },
  tokens: { accessToken: `access-${SECRET}`, refreshToken: `refresh-${SECRET}`, expiresAtMs: 1 },
  savedAtMs: 1,
};

let den = "";
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "sign-ins-"));
  createDenStore(testFolder(den)).open(expect.unreachable);
});
afterEach(() => rmSync(den, { recursive: true, force: true }));

const dir = () => join(den, "connections", "tokens");
const file = () => join(dir(), "cn-a.json");
const store = (waitMs = 2000, folder = testFolder(den)) => createSignInStore(folder, { waitMs });
const save = (from = store()) => from.locked("cn-a", (entry) => entry.write(signIn));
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
    expect(() => store().has("../cn-a")).toThrow("not a connection id");
  });

  it("saves nothing while the host cannot keep the folder here", async () => {
    const folder = {
      ...testFolder(den),
      assertKeptHere: () => {
        throw new Error("not kept here");
      },
    };
    expect(await failure(save(store(2000, folder)))).toContain("not kept here");
    expect(existsSync(file())).toBe(false);
  });

  it("lets one holder in at a time, and clears what a crashed one left half-written", async () => {
    await save();
    const staged = join(dir(), "cn-a.tmp-1");
    writeFileSync(staged, SECRET);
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
    expect([most, existsSync(staged)]).toEqual([1, false]);
  });

  it("waits only so long for a live holder, and only for the same connection", async () => {
    await store().locked("cn-a", async () => {
      expect(await failure(store(100).locked("cn-a", async () => {}))).toContain("locked by another process");
      expect(await store(100).locked("cn-b", async () => "in")).toBe("in");
    });
  });
});
