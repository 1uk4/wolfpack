/** The design catalogue (#/design) is for dev and preview builds only. Next inlines NEXT_PUBLIC_* at build time, so a product build without the flag drops the page.
 *  Turn it on for the preview static build with NEXT_PUBLIC_DESIGN_CATALOGUE=1 (`pnpm build:static:design`; plain `pnpm build:static` leaves it out); `next dev` has it on by default. */
export const DESIGN_CATALOGUE_ENABLED: boolean = process.env.NEXT_PUBLIC_DESIGN_CATALOGUE === "1" || process.env.NODE_ENV === "development";
export const DESIGN_PATH = "/design";
