import { createHash, createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperStore } from "../services/helpers/helper-store.js";
import { main } from "./cli.js";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "hubd-cli-helper-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function helper(...args: string[]) {
  const lines: string[] = [];
  await main(["helper", ...args, "--data-dir", dir], {}, (l) => lines.push(l));
  return lines.join("\n");
}
const fingerprintIn = (text: string) => /hub fingerprint: ([0-9a-f]{64})/.exec(text)![1];
const enrol = () =>
  createHelperStore(dir).enrol({ code: "c".repeat(20), hostId: "h1", helperId: "helper-1", publicKey: `CQ${"A".repeat(41)}`, wolves: [] }, "hub-key");

describe("hubd helper", () => {
  it("prints a code with the fingerprint, keeps the key for the next one, and warns that it replaces a helper", async () => {
    const first = await helper("code", "--host-id", "h1");
    expect(first).toMatch(/enrolment code: [0-9a-f]{6}(-[0-9a-f]{6}){3}/);
    expect(await helper("fingerprint")).toBe(fingerprintIn(first));
    expect(first).not.toContain("replaces");
    await enrol();
    const second = await helper("code", "--host-id", "h1");
    expect(fingerprintIn(second)).toBe(fingerprintIn(first));
    expect(second).toContain("replaces the helper helper-1");
  });

  it("prints the public key the installer takes, and nothing of the private one", async () => {
    await expect(helper("public-key")).rejects.toThrow("no usable helper signing key");
    const fingerprint = fingerprintIn(await helper("code", "--host-id", "h1"));
    const pem = await helper("public-key");
    expect(pem).toMatch(/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/);
    const key = createPublicKey(pem);
    expect(key.asymmetricKeyType).toBe("ed25519");
    expect(
      createHash("sha256")
        .update(key.export({ type: "spki", format: "der" }))
        .digest("hex"),
    ).toBe(fingerprint);
  });

  it("makes no new key on its own once one was lost", async () => {
    const before = fingerprintIn(await helper("code", "--host-id", "h1"));
    rmSync(join(dir, "auth", "helper-signing-key.json"));
    await expect(helper("code", "--host-id", "h1")).rejects.toThrow("new-key");
    const after = fingerprintIn(await helper("new-key"));
    expect(after).not.toBe(before);
    expect(await helper("fingerprint")).toBe(after);
  });

  it("changes nothing for a user who does not own the hub's data", async () => {
    const before = fingerprintIn(await helper("code", "--host-id", "h1"));
    await enrol();
    const other = vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
    await expect(helper("revoke", "helper-1")).rejects.toThrow("owns");
    await expect(helper("new-key")).rejects.toThrow("owns");
    other.mockRestore();
    expect(await helper("fingerprint")).toBe(before);
    expect(await helper("list")).not.toContain("not in force");
  });

  it("counts a helper as revoked when that cannot be read", async () => {
    await enrol();
    writeFileSync(join(dir, "helpers", "revoked"), "");
    expect(createHelperStore(dir).notInForce("helper-1")).toBe(true);
  });

  it("lists a helper whose record cannot be read, with its id", async () => {
    await enrol();
    writeFileSync(join(dir, "helpers", "records", "helper-1"), "{");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await helper("list")).toBe("helper-1  the record cannot be read");
    await helper("revoke", "helper-1");
    expect(await helper("list")).toBe("helper-1  the record cannot be read  not in force");
    vi.restoreAllMocks();
  });

  it("lists a helper, and on revoking it says which keys the computer may still hold", async () => {
    await enrol();
    const store = createHelperStore(dir);
    store.save({ ...store.read("helper-1")!, held: [{ user: "alpha", service: "cn-a" }] });
    expect(await helper("list")).toContain("helper-1  host=h1  key=34ec-81db-daf9-1485-67dc-4254-f938-52d3");
    expect(await helper("list")).toContain("waiting for its first call");
    store.save({ ...store.read("helper-1")!, held: [{ user: "alpha", service: "cn-a", wolf: "w1", gone: true }] });
    expect(await helper("list")).toContain("not yet disconnected: cn-a (alpha, agent w1)");
    store.save({ ...store.read("helper-1")!, held: [{ user: "alpha", service: "cn-a" }] });
    expect(await helper("revoke", "helper-1")).toContain("confirm disconnect alpha cn-a");
    expect(await helper("list")).toContain("not in force");
    await expect(helper("revoke", "nobody")).rejects.toThrow("no such helper");
  });
});
