// The composer's settings write over the SDK: PATCH /v1/threads/:id with tier and/or autonomy.
// The picker offers the three tiers and reads the current values from the thread's own `settings`; the model hint comes from
// the catalog (`models.list()`, see service.ts `queries.models`).
import type { V1Api } from "@wolfpack/client";
import type { ThreadSettingsPatch } from "@wolfpack/protocol";

export type SettingsClient = Pick<V1Api, "threads">;

export function createSettingsWriter(client: SettingsClient): (id: string, patch: ThreadSettingsPatch) => Promise<unknown> {
  return (id, patch) => client.threads.update({ path: { id }, body: patch });
}
