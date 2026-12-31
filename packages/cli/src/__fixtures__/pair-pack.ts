import { createTokenStore } from "@wolfpack/hubd";

type Wolf = "alpha" | "beta";

export async function pairPack(url: string, dataDir: string) {
  const store = createTokenStore(dataDir);
  const owner = store.redeem(store.mintPairingCode({ kind: "console" }).code, "e2e-owner", "console");
  store.setOwner(owner.tokenId, true);
  const operator = { Authorization: `Bearer ${owner.token}` };
  const add = async (path: string, body: unknown) => {
    const tag = (await fetch(`${url}/v1/pack`, { headers: operator })).headers.get("etag");
    const res = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...operator, ...(tag ? { "If-Match": tag } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${await res.text()}`);
  };
  await add("/v1/workspaces", { name: "wolfpack" });
  const machines = {} as Record<Wolf, string>;
  for (const wolf of ["alpha", "beta"] as const) {
    const host = `h-${wolf}`;
    await add("/v1/machines", { name: host });
    await add("/v1/wolves", { name: wolf, machine: host, roles: { wolfpack: "contributor" } });
    machines[wolf] = store.redeem(store.mintPairingCode({ scope: `machine:${host}` }).code, `e2e-${host}`).token;
  }
  return { operator, ownerToken: owner.token, machines };
}
