import { inScope, repoPathOf } from "../scope.mjs";
import { attrString, elementName, findAttr, hasSpread } from "./class-tokens.mjs";

const BUTTONS = new Set(["button", "Button", "IconButton"]);
const ICON_COMPONENT = /Icon$/; // lucide's FooIcon names and any local *Icon component
const WRAPPERS = new Set(["span", "div", "i"]); // a plain wrapper around an icon does not give the button a name

/** A non-empty static name, or any dynamic value (assumed to be a name). An empty string is not a name. */
function named(attr) {
  if (!attr) return false;
  const s = attrString(attr);
  return s === null ? true : s.trim() !== "";
}

/** @type {(code: string, file?: string) => { file: string, code: string }} */
const at = (code, file = "apps/console/src/shared/case.tsx") => ({ file, code });

const doc = {
  enforces: "An icon-only button in the console has an accessible name.",
  why: 'Without one, a screen reader announces only "button".',
  files: ["apps/console/**/*.tsx"],
  examples: {
    good: [
      at(`import { X } from "lucide-react"; const a = <button aria-label="Close"><X /></button>;`),
      at(`import { X } from "lucide-react"; const a = <button title="Close"><X /></button>;`),
      at(`import { X } from "lucide-react"; const a = <button><X /> Close</button>;`),
      at(`import { X } from "lucide-react"; const a = <button><X /><span className="sr-only">Close</span></button>;`),
      at(`import { X } from "lucide-react"; const a = <button {...props}><X /></button>;`), // a spread may carry the name
    ],
    bad: [
      at(`import { X } from "lucide-react"; const a = <button type="button"><X className="size-4" /></button>;`),
      at(`import { X as Cross } from "lucide-react"; const a = <Button size="icon"><Cross /></Button>;`),
      at(`const a = <button><svg viewBox="0 0 1 1" /></button>;`),
      at(`import { X } from "lucide-react"; const a = <button aria-label=""><X /></button>;`),
      at(`import { X } from "lucide-react"; const a = <button><span className="flex"><X /></span></button>;`),
      at(`const a = <button><CloseIcon /></button>;`),
    ],
  },
};
const covers = inScope(doc);

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { missing: "Icon-only button has no accessible name. Add a non-empty aria-label (or aria-labelledby / title)." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename))) return {};
    const icons = new Set(["svg"]);
    const isIcon = (el) => {
      const name = elementName(el.openingElement);
      if (!name) return false;
      if (icons.has(name) || ICON_COMPONENT.test(name)) return true;
      if (!WRAPPERS.has(name)) return false;
      // <span><X /></span>: a wrapper whose only content is icons.
      const kids = el.children.filter((c) => !(c.type === "JSXText" && c.value.trim() === ""));
      return kids.length > 0 && kids.every((c) => c.type === "JSXElement" && isIcon(c));
    };
    return {
      ImportDeclaration(node) {
        if (node.source.value !== "lucide-react") return;
        for (const s of node.specifiers) icons.add(s.local.name);
      },
      JSXElement(node) {
        const open = node.openingElement;
        const name = elementName(open);
        if (!name || !BUTTONS.has(name) || hasSpread(open)) return;
        if (named(findAttr(open, "aria-label")) || named(findAttr(open, "aria-labelledby")) || named(findAttr(open, "title"))) return;
        const kids = node.children.filter((c) => !(c.type === "JSXText" && c.value.trim() === ""));
        if (kids.length === 0) return;
        if (kids.every((c) => c.type === "JSXElement" && isIcon(c))) context.report({ node: open, messageId: "missing" });
      },
    };
  },
};
