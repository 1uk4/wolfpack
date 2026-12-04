// The composer's settings write over the SDK: PATCH /v1/threads/:id with tier and/or autoShip.
// There is no model-catalog or settings-read op in this branch's SDK (`models.list()` is F17a's), so the picker offers the
// three tiers and reads the current values from the thread's own `settings`.
// TODO(F17a): when api.models.list() lands, show the model each tier resolves to.
import type { V1Api } from "@wolfpack/client";
import type { ThreadSettingsPatch } from "@wolfpack/protocol";

export type SettingsClient = Pick<V1Api, "threads">;

export function createSettingsWriter(client: SettingsClient): (id: string, patch: ThreadSettingsPatch) => Promise<unknown> {
	return (id, patch) => client.threads.update({ path: { id }, body: patch });
}
