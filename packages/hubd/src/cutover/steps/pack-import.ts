import { importRegistryToPack } from "../../pack-import.js";
import type { CutoverStep } from "../types.js";
import { packExists, registryFile, resolveIdentity } from "./pack-lib.js";
import { existsSync } from "node:fs";

/** registry.json -> pack.yaml through the existing importer. Keeps registry.json. Runs before pack-identity (the importer refuses to touch an existing pack.yaml). */
export const packImport: CutoverStep = {
  name: "pack-import",
  check: (ctx) => {
    if (packExists(ctx)) return { state: "done", detail: "pack.yaml exists" };
    if (!existsSync(registryFile(ctx.hubData))) return { state: "done", detail: "no registry.json to import" };
    return { state: "pending" };
  },
  plan: (ctx) => {
    const id = resolveIdentity(ctx);
    return [`import registry.json into pack/pack.yaml as pack "${id.packId}" (owner "${id.owner}"); registry.json is kept`];
  },
  run: async (ctx) => {
    const r = await importRegistryToPack(ctx.hubData, resolveIdentity(ctx));
    if (r.status === "imported") ctx.log(`pack-import: ${r.machines} machines, ${r.wolves} wolves, ${r.workspaces} workspaces`);
  },
};
