import { inScope, repoPathOf, targetOf } from "../scope.mjs";

const SYSTEMS = "apps/console/src/systems/";
const SHARED = "apps/console/src/shared";

const inSystem = (system) => `apps/console/src/systems/${system}/views/page.ts`;
const at = (code, file) => ({ file, code });

const doc = {
  enforces: "A file in a console system imports only its own system and src/shared/.",
  why: "Systems stay independent; one reaches another through the route helpers on its manifest.",
  files: ["apps/console/src/systems/**/*.{ts,tsx}"],
  except: ["**/*.test.*"],
  examples: {
    good: [
      at(`import { hashRoute } from "../../../shared/manifest";`, inSystem("work")),
      at(`import { EmptyPage } from "@/src/shared/ui/empty-page";`, inSystem("work")),
      at(`import { Item } from "../model";`, inSystem("work")),
      at(`import { Item } from "@/src/systems/work/model";`, inSystem("work")),
      at(`import { useState } from "react";`, inSystem("work")),
      at(`const m = await import("../model");`, inSystem("work")),
      at(`const m = await import(name);`, inSystem("work")), // not a string literal: not checked
      at(`import work from "../../systems/work";`, "apps/console/static-shell/systems.ts"), // the entry may import systems
    ],
    bad: [
      at(`import pack from "../../pack";`, inSystem("graph")),
      at(`import { x } from "@/src/systems/pack/model";`, inSystem("graph")),
      at(`export { x } from "../../work/api";`, inSystem("graph")),
      at(`import { x } from "@/src/core";`, inSystem("graph")),
      at(`const m = await import("../../pack/api");`, inSystem("graph")),
      at(`const m = import("@/src/core");`, inSystem("graph")),
    ],
  },
};
const covers = inScope(doc);

/**
 * A file under src/systems/<a>/ may import only its own folder and src/shared/ (plus bare package names).
 * Another system is reached through its manifest's route helpers, never by import.
 * Resolved: relative paths and the "@/" alias (the console root). Dynamic import() with a string literal is checked too; require and computed specifiers are not.
 */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      cross: "System '{{from}}' imports system '{{to}}'. Use the route helpers on its manifest, passed in by the shell.",
      outside: "A system may import only its own folder and src/shared/. '{{source}}' is outside both.",
    },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    const file = repoPathOf(context.filename);
    const own = covers(file) && file.startsWith(SYSTEMS) && file.slice(SYSTEMS.length).split("/");
    if (!own || own.length < 2) return {};
    const check = (node) => {
      const source = node.source?.value;
      // Packages are not checked: only relative paths and the "@/" alias.
      if (typeof source !== "string" || !(source.startsWith(".") || source.startsWith("@/"))) return;
      const target = targetOf(source, file).replace(/\/$/, "");
      if (target === SHARED || target.startsWith(`${SHARED}/`)) return;
      if (target.startsWith(SYSTEMS)) {
        const to = target.slice(SYSTEMS.length).split("/")[0];
        if (to === own[0]) return;
        context.report({ node, messageId: "cross", data: { from: own[0], to } });
        return;
      }
      context.report({ node, messageId: "outside", data: { source } });
    };
    return { ImportDeclaration: check, ExportNamedDeclaration: check, ExportAllDeclaration: check, ImportExpression: check };
  },
};
