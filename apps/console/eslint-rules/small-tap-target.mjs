import { attrString, classTokens, elementName, findAttr } from "./class-tokens.mjs";

const BUTTON_COMPONENTS = new Set(["Button", "IconButton"]);
// Fixed sizes of the console Button's icon variants (components/ui/button.tsx), all below 44px.
const ICON_SIZES = { icon: "size-9", "icon-xs": "size-6", "icon-sm": "size-8", "icon-lg": "size-10" };

function dimPx(value) {
	if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 4; // tailwind spacing scale
	if (value === "px") return 1;
	const m = /^\[(\d+(?:\.\d+)?)(px|rem)\]$/.exec(value);
	if (!m) return null;
	return m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1]);
}

// A compensating hit area: a 44px min or fixed size (any variant), the shared hit-area helper, or a ::before/::after that extends past the box.
const COMPENSATION = /(^|:)(min-h-11|min-w-11|size-1[1-9]|size-[2-9]\d|hit-area|(before|after):-inset-)/;

/**
 * An interactive element sized below 44px needs a compensating hit area (max-md:size-11 / min-h-11,
 * or the hit-area helper, which grows the tap target without changing the visual size).
 */
/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		schema: [],
		messages: { small: "Tap target is smaller than 44px. Add `hit-area` (invisible 44px hit area) or a max-md:size-11 / min-h-11 compensation." },
	},
	create(context) {
		return {
			JSXOpeningElement(node) {
				const name = elementName(node);
				if (!name) return;
				const role = attrString(findAttr(node, "role"));
				const interactive = name === "button" || name === "a" || BUTTON_COMPONENTS.has(name) || role === "button";
				if (!interactive) return;
				const tokens = classTokens(findAttr(node, "className"));
				if (BUTTON_COMPONENTS.has(name)) {
					const size = attrString(findAttr(node, "size"));
					if (size && ICON_SIZES[size]) tokens.push(ICON_SIZES[size]);
				}
				if (tokens.some((t) => COMPENSATION.test(t))) return;
				// A variant-prefixed (phone) h-11+ and w-11+ pair is a compensation too, e.g. `max-md:h-11 max-md:w-12`.
				const big = (axis) => tokens.some((t) => t.includes(":") && new RegExp(`(^|:)${axis}-(1[1-9]|[2-9]\\d)$`).test(t));
				if (big("h") && big("w")) return;
				const dim = (prefix) => {
					for (const t of tokens) {
						const m = new RegExp(`^${prefix}-(.+)$`).exec(t);
						if (m) {
							const v = dimPx(m[1]);
							if (v !== null) return v;
						}
					}
					return null;
				};
				const size = dim("size");
				const h = dim("h");
				const w = dim("w");
				const small = (size !== null && size < 44) || (h !== null && h < 44 && w !== null && w < 44);
				if (small) context.report({ node, messageId: "small" });
			},
		};
	},
};
