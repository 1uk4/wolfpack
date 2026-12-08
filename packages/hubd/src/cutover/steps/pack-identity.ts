import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PackFileSchema } from "@wolfpack/protocol";
import { parsePack, readPack, writePack } from "../../pack-file.js";
import { tokensFile } from "../../layout.js";
import type { CutoverContext, CutoverStep } from "../types.js";
import { packExists, readModels, resolveIdentity } from "./pack-lib.js";

const checklistFile = (c: CutoverContext) => join(c.backupDir, "checklist.d", "pack-identity.md");

function names(file: string, pick: (j: any) => string[]): string[] {
  try {
    return pick(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return [];
  }
}

function checklist(ctx: CutoverContext, hasModels: boolean): string {
  const tokens = names(tokensFile(ctx.hubData), (j) => (j.tokens ?? []).filter((t: any) => t.kind !== "worker").map((t: any) => String(t.label ?? t.id)));
  const machines = names(tokensFile(ctx.hubData), (j) => (j.tokens ?? []).filter((t: any) => t.kind === "worker").map((t: any) => String(t.hostId ?? t.label)));
  const keys = names(join(ctx.hubData, "machine-keys.json"), (j) => (j && typeof j === "object" ? Object.keys(j) : []));
  const list = (xs: string[]) => (xs.length ? [...new Set(xs)].sort().map((x) => `  - ${x}`).join("\n") : "  - (none found)");
  return [
    "- Re-pair devices (names only):",
    list(tokens),
    "- Re-check machine links:",
    list(machines),
    "- Re-enter keys held by machines (names only):",
    list(keys),
    "- Re-add plugins and channels in the pack settings (the old registry held none).",
    ...(hasModels ? [] : ["- Add a `models:` block to pack.yaml (no --models-from was given)."]),
    "",
  ].join("\n");
}

/** Identity and models in pack.yaml: creates a minimal pack when none exists, otherwise fills only what is missing. */
export const packIdentity: CutoverStep = {
  name: "pack-identity",
  check: async (ctx) => {
    if (!packExists(ctx) || !existsSync(checklistFile(ctx))) return { state: "pending" };
    if (ctx.options?.modelsFrom && !(await readPack(ctx.hubData))?.models) return { state: "pending", detail: "models missing" };
    return { state: "done" };
  },
  plan: (ctx) => {
    const id = resolveIdentity(ctx);
    return [`ensure pack/pack.yaml has id "${id.packId}", name "${id.name}", owner "${id.owner}"${ctx.options?.modelsFrom ? ", models from the models file" : " (no models: checklist line)"}; never overwrite existing fields`, "write checklist.d/pack-identity.md"];
  },
  run: async (ctx) => {
    const models = ctx.options?.modelsFrom ? readModels(ctx.options.modelsFrom) : undefined;
    const cur = await readPack(ctx.hubData);
    if (!cur) {
      const id = resolveIdentity(ctx);
      await writePack(ctx.hubData, parsePack({ version: 1, revision: 0, pack: { id: id.packId, name: id.name, owner: id.owner }, ...(models ? { models } : {}) }));
    } else if (!cur.models && models) {
      await writePack(ctx.hubData, parsePack({ ...cur, models }));
    }
    const final = await readPack(ctx.hubData);
    PackFileSchema.parse(final);
    mkdirSync(join(ctx.backupDir, "checklist.d"), { recursive: true });
    writeFileSync(checklistFile(ctx), checklist(ctx, !!final?.models));
  },
};
