// wolfpack-test: no-cache
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";

// The console-a11y rules (apps/console/eslint-rules, loaded by oxlint as a jsPlugin), run through the oxlint binary on small
// source files: a valid case reports nothing, an invalid one reports exactly its rule once.
const root = resolve(import.meta.dirname, "../../../../..");
const rules = resolve(root, "apps/console/eslint-rules/index.mjs");
const oxlint = resolve(root, "node_modules/.bin/oxlint");
const work = mkdtempSync(join(tmpdir(), "console-a11y-"));
after(() => rmSync(work, { recursive: true, force: true }));

type Case = { code: string; filename?: string };
const cases: { rule: string; file: string; code: string; invalid: boolean }[] = [];
let n = 0;

function suite(rule: string, set: { valid: Case[]; invalid: Case[] }): void {
  for (const [invalid, list] of [
    [false, set.valid],
    [true, set.invalid],
  ] as const) {
    for (const c of list) {
      const file = join(work, (c.filename ?? "/repo/apps/console/src/shared/case.tsx").replace(/^\/repo\//, ""));
      cases.push({ rule, file: join(dirname(file), `c${n++}-${file.slice(dirname(file).length + 1)}`), code: c.code, invalid });
    }
  }
}

suite("icon-button-name", {
  valid: [
    { code: `import { X } from "lucide-react"; const a = <button aria-label="Close"><X /></button>;` },
    { code: `import { X } from "lucide-react"; const a = <button title="Close"><X /></button>;` },
    { code: `import { X } from "lucide-react"; const a = <button><X /> Close</button>;` },
    { code: `import { X } from "lucide-react"; const a = <button><X /><span className="sr-only">Close</span></button>;` },
    { code: `import { X } from "lucide-react"; const a = <button {...props}><X /></button>;` }, // a spread may carry the name
  ],
  invalid: [
    { code: `import { X } from "lucide-react"; const a = <button type="button"><X className="size-4" /></button>;` },
    { code: `import { X as Cross } from "lucide-react"; const a = <Button size="icon"><Cross /></Button>;` },
    { code: `const a = <button><svg viewBox="0 0 1 1" /></button>;` },
    { code: `import { X } from "lucide-react"; const a = <button aria-label=""><X /></button>;` },
    { code: `import { X } from "lucide-react"; const a = <button><span className="flex"><X /></span></button>;` },
    { code: `const a = <button><CloseIcon /></button>;` },
  ],
});

suite("small-tap-target", {
  valid: [
    { code: `const a = <button className="size-8 max-md:size-11">x</button>;` },
    { code: `const a = <button className="size-6 hit-area">x</button>;` },
    { code: `const a = <button className="relative size-9 before:absolute before:-inset-[5px]">x</button>;` },
    { code: `const a = <button className="h-7 w-7 min-h-11 min-w-11">x</button>;` },
    { code: `const a = <button className="h-7 w-full">x</button>;` },
    { code: `const a = <button className="h-4.5 w-8 max-md:h-11 max-md:w-12">x</button>;` },
    { code: `const a = <div className="size-6" />;` },
    { code: `const a = <button className={cn("flex size-7", open && "max-md:size-11")}>x</button>;` },
    { code: `const a = <Button size="icon" className="hit-area">x</Button>;` },
    { code: `const a = <button className="size-6 hit-area-row">x</button>;` },
    { code: 'const a = <button className={`size-6 ${"hit-area"}`}>x</button>;' },
  ],
  invalid: [
    { code: `const a = <button className="size-7 rounded">x</button>;` },
    { code: `const a = <a href="/x" className="h-6 w-6">x</a>;` },
    { code: `const a = <div role="button" className="h-[30px] w-[30px]" />;` },
    { code: `const a = <Button size="icon-xs" variant="ghost">x</Button>;` },
    { code: `const a = <button className={cn("size-10", x && "p-1")}>x</button>;` },
    { code: `const a = <button className="size-8 md:size-11">x</button>;` }, // desktop-only compensation leaves the phone short
    { code: `const a = <button className="h-6 px-2">x</button>;` }, // short with no width compensation
    { code: `const a = <button className="w-7 min-h-11">x</button>;` }, // min-h-11 alone with a small width
    { code: `const a = <button className="size-7 before:absolute before:-inset-x-2">x</button>;` }, // a horizontal-only inset is one-sided
    { code: `const a = <Link href="/x" className="size-7">x</Link>;` },
    { code: `const a = <summary className="size-7">x</summary>;` },
    { code: `const a = <button className={cn({ "size-6": open })}>x</button>;` },
    { code: "const a = <button className={`flex size-6`}>x</button>;" },
  ],
});

suite("no-raw-viewport", {
  valid: [
    { code: `const a = <div className="h-app max-h-vp-60 pb-safe max-md:pt-safe" />;` },
    { code: `const a = <div className="pb-[max(1rem,var(--safe-bottom))] max-h-[calc(var(--dvh)-8rem)]" />;` },
    { code: `const a = <div style={{ paddingBottom: "var(--safe-bottom)" }} />;` },
    { code: `const a = <div className="max-h-[60vh] h-full" />;` }, // a plain vh cap is not the phone-viewport bug
    { code: `const probe = "env(safe-area-inset-top)";` }, // a name that is not class/style-like
    { code: `const row = cn("h-app", x && "max-h-vp-60");` },
    { code: `el.style.cssText = "padding-top:var(--safe-top)";` },
  ],
  invalid: [
    { code: `const a = <div className="pb-[env(safe-area-inset-bottom)]" />;` },
    { code: "const a = <div className={`flex h-dvh ${x}`} />;" },
    { code: `const a = <div className="max-md:min-h-screen" />;` },
    { code: `const a = <div className="h-screen" />;` },
    { code: `const a = <div className="max-h-[60dvh]" />;` },
    { code: `const a = <div className={cn(open && "h-[100vh]")} />;` },
    { code: `const a = <div style={{ paddingBottom: "env(safe-area-inset-bottom)" }} />;` },
    { code: `const a = <div style={{ maxHeight: "calc(100dvh - 8px)" }} />;` },
    { code: `const row = cn("flex h-dvh", x);` },
    { code: `const row = cva("pb-[env(safe-area-inset-bottom)]", { variants: {} });` },
    { code: `const rowClass = "max-h-[60dvh]";` },
    { code: `const props = { className: "min-h-screen" };` },
    { code: `el.style.cssText = "padding-top:env(safe-area-inset-top)";` },
    { code: `const a = <div className={cn("h-dvh")} />;` }, // one report, not one per container
  ],
});

const inSystem = (system: string) => `/repo/apps/console/src/systems/${system}/views/page.ts`;

suite("no-cross-system-import", {
  valid: [
    { filename: inSystem("work"), code: `import { hashRoute } from "../../../shared/manifest";` },
    { filename: inSystem("work"), code: `import { EmptyPage } from "@/src/shared/ui/empty-page";` },
    { filename: inSystem("work"), code: `import { Item } from "../model";` },
    { filename: inSystem("work"), code: `import { Item } from "@/src/systems/work/model";` },
    { filename: inSystem("work"), code: `import { useState } from "react";` },
    { filename: inSystem("work"), code: `const m = await import("../model");` },
    { filename: inSystem("work"), code: `const m = await import(name);` }, // not a string literal: not checked
    { filename: "/repo/apps/console/static-shell/systems.ts", code: `import work from "../../systems/work";` }, // the entry may import systems
  ],
  invalid: [
    { filename: inSystem("graph"), code: `import pack from "../../pack";` },
    { filename: inSystem("graph"), code: `import { x } from "@/src/systems/pack/model";` },
    { filename: inSystem("graph"), code: `export { x } from "../../work/api";` },
    { filename: inSystem("graph"), code: `import { x } from "@/src/core";` },
    { filename: inSystem("graph"), code: `const m = await import("../../pack/api");` },
    { filename: inSystem("graph"), code: `const m = import("@/src/core");` },
  ],
});

const names = ["icon-button-name", "small-tap-target", "no-raw-viewport", "no-cross-system-import"];

describe("console-a11y oxlint rules", () => {
  const reported = new Map<string, string[]>();
  for (const c of cases) {
    mkdirSync(dirname(c.file), { recursive: true });
    writeFileSync(c.file, c.code);
  }
  const config = join(work, "oxlintrc.json");
  writeFileSync(
    config,
    JSON.stringify({
      plugins: [],
      categories: { correctness: "off" },
      jsPlugins: [{ name: "console-a11y", specifier: rules }],
      rules: Object.fromEntries(names.map((r) => [`console-a11y/${r}`, "error"])),
    }),
  );
  const run = spawnSync(oxlint, ["-c", config, "-f", "json", work], { encoding: "utf8" });
  const out = JSON.parse(run.stdout) as { diagnostics: { code: string; filename: string }[] };
  for (const d of out.diagnostics) reported.set(d.filename, [...(reported.get(d.filename) ?? []), d.code]);
  for (const rule of names) {
    describe(rule, () => {
      for (const c of cases.filter((x) => x.rule === rule)) {
        const key = [...reported.keys()].find((k) => k.endsWith(c.file.slice(work.length + 1))) ?? "";
        it(`${c.invalid ? "reports" : "accepts"} ${c.code.slice(0, 80)}`, () => {
          assert.deepEqual(
            (reported.get(key) ?? []).filter((code) => code === `console-a11y(${rule})`),
            c.invalid ? [`console-a11y(${rule})`] : [],
          );
        });
      }
    });
  }
});
