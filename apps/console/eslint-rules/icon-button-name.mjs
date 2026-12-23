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

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { missing: "Icon-only button has no accessible name. Add a non-empty aria-label (or aria-labelledby / title)." },
  },
  create(context) {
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
