import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The phone shell primitives (top of app/globals.css) are custom utilities twMerge does not know:
// register them in the height / padding groups so a later h-full or pt-4 still overrides them.
const isVpPercent = (v: string) => /^\d+$/.test(v);
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      h: [{ h: ["app", { vp: [isVpPercent] }] }],
      "min-h": [{ "min-h": ["app"] }],
      "max-h": [{ "max-h": ["app", { vp: [isVpPercent] }] }],
      pt: [{ pt: ["safe"] }],
      pb: [{ pb: ["safe"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
