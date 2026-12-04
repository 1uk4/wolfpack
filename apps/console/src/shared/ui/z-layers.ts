/** The one z scale. Use these instead of ad hoc z-index numbers. */
export const Z = { base: 10, sticky: 20, dropdown: 30, sheet: 40, modal: 50, toast: 60 } as const;
export type ZLayer = keyof typeof Z;

/** Literal class strings so Tailwind sees them. */
export const zClass: Record<ZLayer, string> = {
	base: "z-10",
	sticky: "z-20",
	dropdown: "z-30",
	sheet: "z-40",
	modal: "z-50",
	toast: "z-60",
};
