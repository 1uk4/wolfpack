import { findAttr } from "./class-tokens.mjs";

// Raw phone-viewport spellings. The only allowed home is the primitives block at the top of app/globals.css
// (--safe-*, --dvh, h-app / min-h-app / max-h-app, h-vp-N / max-h-vp-N, pt-safe / pb-safe).
const PATTERNS = [
  [/env\(\s*safe-area-inset/, "env(safe-area-inset-*): use var(--safe-top|right|bottom|left), pt-safe or pb-safe"],
  [/\d(?:dvh|svh|lvh)\b/, "a dvh/svh/lvh unit: use h-app, max-h-app, h-vp-N, max-h-vp-N or var(--dvh)"],
  [/\b100vh\b/, "100vh: use h-app or var(--dvh) (100vh is taller than the visible phone viewport)"],
  [/(?<![\w-])(?:[\w-]+:)*(?:min-|max-)?h-(?:screen|dvh|svh|lvh)(?![\w-])/, "h-screen / min-h-screen / h-dvh: use h-app, min-h-app or max-h-app"],
];

const CLASS_CALLS = new Set(["cn", "clsx", "cva", "twMerge", "classNames"]);
const CLASS_NAME = /class|Class|style|Style|cssText/;

/**
 * Raw safe-area and viewport-height spellings. They are the top recurring phone-polish fix (a band under the composer,
 * a clipped sheet), so they live in one primitives block instead of being re-derived per screen.
 *
 * Scanned: string and template literals inside JSX className / style props; arguments of cn() / clsx() / cva() / twMerge();
 * values assigned to a variable, property or member whose name matches /class|style|cssText/ (so `const rowClass = "..."`,
 * `{ className: "..." }` and `el.style.cssText = "..."`).
 * Not scanned: strings reaching a class through other names (`const x = "h-dvh"; <div className={x}>` flags the declaration
 * only if x's name matches), and .css files (tests/core/ui/no-raw-viewport-css.test.ts covers those).
 */
/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { raw: "Raw viewport unit: {{what}}. The phone shell primitives (top of app/globals.css) are the only place to spell it." },
  },
  create(context) {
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
