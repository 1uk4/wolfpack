import { elementName, findAttr, hasSpread } from "./class-tokens.mjs";

const BUTTONS = new Set(["button", "Button", "IconButton"]);

/** A button whose only content is an icon (lucide-react component or svg) needs aria-label, aria-labelledby or title. */
export default {
	meta: {
		type: "problem",
		schema: [],
		messages: { missing: "Icon-only button has no accessible name. Add aria-label (or aria-labelledby / title)." },
	},
	create(context) {
		const icons = new Set(["svg"]);
		return {
			ImportDeclaration(node) {
				if (node.source.value !== "lucide-react") return;
				for (const s of node.specifiers) icons.add(s.local.name);
			},
			JSXElement(node) {
				const open = node.openingElement;
				const name = elementName(open);
				if (!name || !BUTTONS.has(name) || hasSpread(open)) return;
				if (findAttr(open, "aria-label") || findAttr(open, "aria-labelledby") || findAttr(open, "title")) return;
				const kids = node.children.filter((c) => !(c.type === "JSXText" && c.value.trim() === ""));
				if (kids.length === 0) return;
				const iconOnly = kids.every((c) => c.type === "JSXElement" && icons.has(elementName(c.openingElement) ?? ""));
				if (iconOnly) context.report({ node: open, messageId: "missing" });
			},
		};
	},
};
