import { inScope, repoPathOf } from "../scope.mjs";
import { findAttr } from "./class-tokens.mjs";

// Raw phone-viewport spellings. The only allowed home is the primitives block at the top of apps/console/static-shell/app/globals.css
// (--safe-*, --dvh, h-app / min-h-app / max-h-app, h-vp-N / max-h-vp-N, pt-safe / pb-safe).
const PATTERNS = [
  [/env\(\s*safe-area-inset/, "env(safe-area-inset-*): use var(--safe-top|right|bottom|left), pt-safe or pb-safe"],
  [/\d(?:dvh|svh|lvh)\b/, "a dvh/svh/lvh unit: use h-app, max-h-app, h-vp-N, max-h-vp-N or var(--dvh)"],
  [/\b100vh\b/, "100vh: use h-app or var(--dvh) (100vh is taller than the visible phone viewport)"],
  [/(?<![\w-])(?:[\w-]+:)*(?:min-|max-)?h-(?:screen|dvh|svh|lvh)(?![\w-])/, "h-screen / min-h-screen / h-dvh: use h-app, min-h-app or max-h-app"],
];

const CLASS_CALLS = new Set(["cn", "clsx", "cva", "twMerge", "classNames"]);
const CLASS_NAME = /class|Class|style|Style|cssText/;

/** @type {(code: string, file?: string) => { file: string, code: string }} */
const at = (code, file = "apps/console/src/shared/case.tsx") => ({ file, code });

const doc = {
  enforces: "Console code does not spell safe-area insets or viewport heights in classes and styles.",
  why: "They are the top recurring phone layout fix, so only the primitives at the top of apps/console/static-shell/app/globals.css spell them.",
  files: ["apps/console/**/*.tsx"],
  examples: {
    good: [
      at(`const a = <div className="h-app max-h-vp-60 pb-safe max-md:pt-safe" />;`),
      at(`const a = <div className="pb-[max(1rem,var(--safe-bottom))] max-h-[calc(var(--dvh)-8rem)]" />;`),
      at(`const a = <div style={{ paddingBottom: "var(--safe-bottom)" }} />;`),
      at(`const a = <div className="max-h-[60vh] h-full" />;`), // a plain vh cap is not the phone-viewport bug
      at(`const probe = "env(safe-area-inset-top)";`), // a name that is not class/style-like
      at(`const row = cn("h-app", x && "max-h-vp-60");`),
      at(`el.style.cssText = "padding-top:var(--safe-top)";`),
    ],
    bad: [
      at(`const a = <div className="pb-[env(safe-area-inset-bottom)]" />;`),
      at("const a = <div className={`flex h-dvh ${x}`} />;"),
      at(`const a = <div className="max-md:min-h-screen" />;`),
      at(`const a = <div className="h-screen" />;`),
      at(`const a = <div className="max-h-[60dvh]" />;`),
      at(`const a = <div className={cn(open && "h-[100vh]")} />;`),
      at(`const a = <div style={{ paddingBottom: "env(safe-area-inset-bottom)" }} />;`),
      at(`const a = <div style={{ maxHeight: "calc(100dvh - 8px)" }} />;`),
      at(`const row = cn("flex h-dvh", x);`),
      at(`const row = cva("pb-[env(safe-area-inset-bottom)]", { variants: {} });`),
      at(`const rowClass = "max-h-[60dvh]";`),
      at(`const props = { className: "min-h-screen" };`),
      at(`el.style.cssText = "padding-top:env(safe-area-inset-top)";`),
      at(`const a = <div className={cn("h-dvh")} />;`), // one report, not one per container
    ],
  },
};
const covers = inScope(doc);

/**
 * Raw safe-area and viewport-height spellings. They are the top recurring phone-polish fix (a band under the composer,
 * a clipped sheet), so they live in one primitives block instead of being re-derived per screen.
 *
 * Scanned: string and template literals inside JSX className / style props; arguments of cn() / clsx() / cva() / twMerge();
 * values assigned to a variable, property or member whose name matches /class|style|cssText/ (so `const rowClass = "..."`,
 * `{ className: "..." }` and `el.style.cssText = "..."`).
 * Not scanned: strings reaching a class through other names (`const x = "h-dvh"; <div className={x}>` flags the declaration
 * only if x's name matches), and .css files.
 */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      raw: "Raw viewport unit: {{what}}. The phone shell primitives (top of apps/console/static-shell/app/globals.css) are the only place to spell it.",
    },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename))) return {};
    const seen = new WeakSet();
    const check = (node, text) => {
      if (seen.has(node)) return;
      const hit = PATTERNS.find(([re]) => re.test(text));
      if (!hit) return;
      seen.add(node);
      context.report({ node, messageId: "raw", data: { what: hit[1] } });
    };
    /** Check every string / template chunk under a node. */
    const scan = (node) => {
      if (!node || typeof node.type !== "string") return;
      if (node.type === "Literal") return void (typeof node.value === "string" && check(node, node.value));
      if (node.type === "TemplateElement") return void check(node, node.value.cooked ?? "");
      for (const key of Object.keys(node)) {
        if (key === "parent" || key === "loc" || key === "range") continue;
        const v = node[key];
        if (Array.isArray(v)) v.forEach(scan);
        else if (v && typeof v.type === "string") scan(v);
      }
    };
    const nameOf = (n) =>
      n?.type === "Identifier" ? n.name : n?.type === "Literal" ? String(n.value) : n?.type === "MemberExpression" ? nameOf(n.property) : null;
    const matches = (n) => {
      const name = nameOf(n);
      return name !== null && CLASS_NAME.test(name);
    };
    return {
      JSXOpeningElement(node) {
        for (const name of ["className", "style"]) scan(findAttr(node, name)?.value);
      },
      CallExpression(node) {
        const callee = node.callee.type === "Identifier" ? node.callee.name : null;
        if (callee && CLASS_CALLS.has(callee)) node.arguments.forEach(scan);
      },
      VariableDeclarator(node) {
        if (matches(node.id)) scan(node.init);
      },
      AssignmentExpression(node) {
        if (matches(node.left)) scan(node.right);
      },
      Property(node) {
        if (matches(node.key)) scan(node.value);
      },
    };
  },
};
