import { z } from "zod";
import { UPDATE_STAGES } from "../pack/update-enums.js";

/**
 * What the hub says about updates (decision 0071). `GET /v1/updates`: one row for the hub and one per machine, each with what it runs, the newer
 * stable or main release when there is one, the host updater's stage, and the commands the machine advertised (so a view offers "Update now"
 * only where `update.run` is there). `GET /v1/updates/notes`: the release notes of one release, fetched by the hub (the browser never calls GitHub).
 */

/** The components that have release notes (a release tag is `<component>/v<version>`). */
export const UPDATE_NOTE_COMPONENTS = ["console", "hubd", "wolfd", "workerd", "desktop"] as const;

export const UpdateRowSchema = z
  .object({
    /** The component: `hubd` for the hub, `workerd` for a machine. */
    name: z.string().min(1),
    /** The machine this row is about; null for the hub itself. */
    machine: z.string().nullable(),
    channel: z.enum(["stable", "main"]),
    /** The version it runs; null when it has not reported one. */
    current: z.string().nullable(),
    /** The newer release, or null when it is up to date (or the hub cannot tell). */
    available: z.string().nullable(),
    notesUrl: z.string().nullable(),
    /** The host updater's stage when the machine reported one (installing, failed, ...); null when it did not. */
    state: z.enum(UPDATE_STAGES).nullable(),
    online: z.boolean(),
    /** The command kinds the machine advertised in its hello. */
    commands: z.array(z.string()),
  })
  .strict();

export const UpdatesViewSchema = z
  .object({
    channel: z.enum(["stable", "main"]),
    /** When the release manifest was last fetched (ISO); null when never. */
    checkedAt: z.string().nullable(),
    /** True when at least one row is known to be behind. */
    outdated: z.boolean(),
    /** Why the manifest could not be read; the rows then carry no `available`. */
    manifestError: z.string().optional(),
    components: z.array(UpdateRowSchema),
  })
  .strict();
export type UpdatesViewOut = z.infer<typeof UpdatesViewSchema>;

export const UpdateNotesQuerySchema = z
  .object({
    component: z.enum(UPDATE_NOTE_COMPONENTS),
    version: z.string().regex(/^\d+\.\d+\.\d+(-main\.\d+)?$/, "version is X.Y.Z or X.Y.Z-main.N"),
  })
  .strict();

export const UpdateNotesSchema = z
  .object({
    component: z.string(),
    version: z.string(),
    /** `none`: no release or no notes. `unavailable`: GitHub did not answer; `url` is then set only for a stable version, which has a release. */
    status: z.enum(["ok", "none", "unavailable"]),
    body: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();
export type UpdateNotesOut = z.infer<typeof UpdateNotesSchema>;
