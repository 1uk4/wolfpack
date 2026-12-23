import { attrString, classTokens, elementName, findAttr } from "./class-tokens.mjs";

const BUTTON_COMPONENTS = new Set(["Button", "IconButton"]);
const LINKS = new Set(["a", "Link"]);
// Fixed sizes of the console Button's icon variants (components/ui/button.tsx), all below 44px.
const ICON_SIZES = { icon: "size-9", "icon-xs": "size-6", "icon-sm": "size-8", "icon-lg": "size-10" };

function dimPx(value) {
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 4; // tailwind spacing scale
  if (value === "px") return 1;
  const m = /^\[(\d+(?:\.\d+)?)(px|rem)\]$/.exec(value);
  if (!m) return null;
  return m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1]);
}

/** Split `max-md:size-11` into its variants and the utility. */
function split(token) {
  const i = token.lastIndexOf(":");
  return { variants: i < 0 ? [] : token.slice(0, i).split(":"), util: token.slice(i + 1) };
}

/** A token applies on a phone when it has no variant, only max-* variants, or targets a pseudo-element. md:size-11 does not compensate the phone. */
function phoneApplies(variants) {
  return variants.every((v) => v.startsWith("max-") || v === "before" || v === "after");
}

/**
 * An interactive element sized below 44px needs a compensating hit area on both axes: the shared hit-area / hit-area-row helpers
 * (an invisible 44px ::before), an all-sided before:-inset-*, or a phone-applicable size-11 / h-11+w-11 / min-h-11+min-w-11.
 * A one-sided fix (min-h-11 with a small width) or a desktop-only one (md:size-11) is not enough.
 */
/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      small:
        "Tap target is smaller than 44px. Add `hit-area` / `hit-area-row` (invisible 44px hit area) or a max-md:size-11 / min-h-11 + min-w-11 compensation.",
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = elementName(node);
        if (!name) return;
        const role = attrString(findAttr(node, "role"));
        const interactive = name === "button" || name === "summary" || LINKS.has(name) || BUTTON_COMPONENTS.has(name) || role === "button";
        if (!interactive) return;
        const tokens = classTokens(findAttr(node, "className"));
        if (BUTTON_COMPONENTS.has(name)) {
          const size = attrString(findAttr(node, "size"));
          if (size && ICON_SIZES[size]) tokens.push(ICON_SIZES[size]);
        }
        const parsed = tokens.map(split);
        // Whole-box compensation: the hit-area helpers, or a ::before/::after pushed out on all sides.
        if (
          parsed.some(
            ({ variants, util }) =>
              phoneApplies(variants) &&
              (/^hit-area(-row)?$/.test(util) || (/^-inset-(?!x-|y-)/.test(util) && variants.some((v) => v === "before" || v === "after"))),
          )
        )
          return;

        // Per axis: the declared size, whether a phone-applicable class lifts it to 44px, and whether it is naturally large.
        const axis = (a) => {
          let size = null;
          let comp = false;
          let fill = false;
          for (const { variants, util } of parsed) {
            const applies = phoneApplies(variants);
            const plain = variants.length === 0;
            let m = new RegExp(`^(?:size|${a})-(.+)$`).exec(util);
            if (m) {
              const v = dimPx(m[1]);
              if (v !== null) {
                if (plain) size = v;
                if (v >= 44 && applies) comp = true;
              } else if (plain && (m[1] === "full" || m[1] === "screen")) fill = true;
            }
            m = new RegExp(`^min-${a}-(.+)$`).exec(util);
            if (m && applies) {
              const v = dimPx(m[1]);
              if (v !== null && v >= 44) comp = true;
            }
            if (plain && (util === "flex-1" || util === "grow") && a === "w") fill = true;
          }
          return { size, comp, natural: fill || (size !== null && size >= 44) };
        };
        const h = axis("h");
        const w = axis("w");
        const smallH = h.size !== null && h.size < 44 && !h.comp;
        const smallW = w.size !== null && w.size < 44 && !w.comp;
        // h-7 w-full: only the height is short and the width is naturally wide; accepted.
        // h-6 alone (width unknown) or min-h-11 with a small width: one-sided, flagged.
        if ((smallH && !w.natural) || (smallW && !h.natural)) context.report({ node, messageId: "small" });
      },
    };
  },
};
