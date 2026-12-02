/** GET /v1/settings (hubd): the hub's prompts, effective config (secrets masked) and build version. Read-only. */
import { z } from "zod";

export const HubPromptSchema = z.object({
  id: z.string(),
  group: z.string(),
  label: z.string(),
  /** The raw text the running build uses (templates keep their placeholders). */
  text: z.string(),
});
export type HubPrompt = z.infer<typeof HubPromptSchema>;

export const HubSettingsSchema = z.object({
  version: z.string(),
  /** Minimum client version (semver `X-Wolfpack-Client`); older clients get 426 version_mismatch. Unset = no floor. */
  minClientVersion: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/).optional(),
  prompts: z.array(HubPromptSchema),
  /** Effective config as loaded; every secret is replaced by `{ set: true }` (or `{ set: false }`), never the value. */
  config: z.record(z.string(), z.unknown()),
});
export type HubSettings = z.infer<typeof HubSettingsSchema>;
