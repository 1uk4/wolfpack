import { describe, expect, it } from "vitest";
import {
  generateMachineKeyPair,
  helperFingerprint,
  keyFingerprint,
  seal,
  supportsX25519,
  unseal,
  connectionSealContext,
  signInSealContext,
  googleClientSealContext,
} from "./seal.js";

const ctx = { hostId: "mac-1", cmdId: "c-abc", slot: "anthropic" };

describe("seal", () => {
  it("round-trips a key and carries issuedAt", async () => {
    const m = await generateMachineKeyPair();
    const sealed = await seal(m.publicKey, { ...ctx, key: "sk-ant-secret-value", issuedAt: 1_700_000_000_000 });
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain("secret");
    expect(await unseal(m.privateKeyPkcs8, sealed, ctx)).toEqual({ key: "sk-ant-secret-value", issuedAt: 1_700_000_000_000 });
  });

  it("refuses a seal opened for another host, command or slot (AAD mismatch)", async () => {
    const m = await generateMachineKeyPair();
    const sealed = await seal(m.publicKey, { ...ctx, key: "k", issuedAt: 1 });
    for (const bad of [
      { ...ctx, hostId: "other" },
      { ...ctx, cmdId: "c-zzz" },
      { ...ctx, slot: "deepgram" },
    ]) {
      await expect(unseal(m.privateKeyPkcs8, sealed, bad)).rejects.toThrow();
    }
  });

  it("does not open a service key for another address, header or private-network approval", async () => {
    const m = await generateMachineKeyPair();
    const bound = { wolf: "w", changeId: "ch-1", connectionId: "cn-1", url: "https://a.example/mcp", keyHeader: "Authorization" };
    const sealed = await seal(m.publicKey, { ...connectionSealContext(bound), key: "k", issuedAt: 1 });
    expect((await unseal(m.privateKeyPkcs8, sealed, connectionSealContext(bound))).key).toBe("k");
    for (const swapped of [{ url: "https://b.example/mcp" }, { keyHeader: "X-Key" }, { privateOrigin: "https://a.example" }]) {
      await expect(unseal(m.privateKeyPkcs8, sealed, connectionSealContext({ ...bound, ...swapped }))).rejects.toMatchObject({ name: "OperationError" });
    }
  });

  it("opens a pasted sign-in address only for its own attempt, and never as a key", async () => {
    const m = await generateMachineKeyPair();
    const bound = { wolf: "w", changeId: "ch-2", attemptId: "ch-1", connectionId: "cn-1", url: "https://a.example/mcp" };
    const sealed = await seal(m.publicKey, { ...signInSealContext(bound), key: "pasted", issuedAt: 1 });
    expect((await unseal(m.privateKeyPkcs8, sealed, signInSealContext(bound))).key).toBe("pasted");
    const others = [
      { attemptId: "ch-0" },
      { changeId: "ch-9" },
      { wolf: "v" },
      { connectionId: "cn-2" },
      { url: "https://b.example/mcp" },
      { privateOrigin: "https://a.example" },
    ].map((swapped) => signInSealContext({ ...bound, ...swapped }));
    others.push(connectionSealContext({ ...bound, keyHeader: "ch-1" }));
    for (const context of others) await expect(unseal(m.privateKeyPkcs8, sealed, context)).rejects.toMatchObject({ name: "OperationError" });
  });

  it("opens a sealed Google client only for its own wolf, change, connection and address", async () => {
    const m = await generateMachineKeyPair();
    const bound = { wolf: "w", changeId: "ch-1", connectionId: "cn-1", url: "https://example.com/?a=1" };
    const sealed = await seal(m.publicKey, { ...googleClientSealContext(bound), key: "client", issuedAt: 1 });
    expect((await unseal(m.privateKeyPkcs8, sealed, googleClientSealContext(bound))).key).toBe("client");
    const others = [{ wolf: "v" }, { changeId: "ch-9" }, { connectionId: "cn-2" }, { url: "https://example.com/?a=2" }].map((swapped) =>
      googleClientSealContext({ ...bound, ...swapped }),
    );
    others.push(signInSealContext({ ...bound, attemptId: "ch-1" }), connectionSealContext({ ...bound, keyHeader: "Authorization" }));
    for (const context of others) await expect(unseal(m.privateKeyPkcs8, sealed, context)).rejects.toMatchObject({ name: "OperationError" });
  });

  it("refuses a seal made for a different machine key, and garbage", async () => {
    const a = await generateMachineKeyPair();
    const b = await generateMachineKeyPair();
    const sealed = await seal(a.publicKey, { ...ctx, key: "k", issuedAt: 1 });
    await expect(unseal(b.privateKeyPkcs8, sealed, ctx)).rejects.toThrow();
    await expect(unseal(a.privateKeyPkcs8, "v1.not-base64-json", ctx)).rejects.toThrow();
  });

  it("fingerprints a public key as a stable 16 hex string", async () => {
    // sha256 of 32 zero bytes starts 66687aadf862bd77
    expect(await keyFingerprint("A".repeat(43))).toBe("66687aadf862bd77");
  });

  it("fingerprints a helper's key long enough to decide who may open a typed key", async () => {
    expect(await helperFingerprint("A".repeat(43))).toBe("6668-7aad-f862-bd77-6c8f-c18b-8e9f-8e20");
  });

  it("detects X25519 support", async () => {
    expect(await supportsX25519()).toBe(true);
  });
});
