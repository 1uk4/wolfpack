import { z } from "zod";

/** ISO datetime with offset; shared by the schema files, not part of the public surface. */
export const IsoSchema = z.iso.datetime({ offset: true });
