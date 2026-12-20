import { createHash } from "node:crypto";

/** Hex sha256 of a buffer; shared by the tar export (export.ts) and the dev snapshot (snapshot.ts). */
export const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
