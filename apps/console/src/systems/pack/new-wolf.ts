// "New wolf" (Launch F): the write and the pure form rules. One hub call: POST /v1/wolves with the pack etag; the target machine's workerd then starts the wolf.
import type { QueryKey } from "@tanstack/react-query";
import type { ModelRow } from "@wolfpack/protocol";
import type { MutationDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation } from "../../shared/query/hooks";

export interface NewWolfInput {
  name: string;
  machine: string;
  domain: string;
  model: string;
}
export type NewWolfField = "name" | "machine" | "domain" | "model";
export type NewWolfErrors = Partial<Record<NewWolfField, string>>;

/** The hub's wolf-name rule (hubd pack-routes WOLF_NAME, no length limit). */
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const FIELDS: readonly NewWolfField[] = ["name", "machine", "domain", "model"];

/** Client-side checks, the same rule the hub applies; empty object = ready to send. */
export function validateNewWolf(v: NewWolfInput): NewWolfErrors {
  const e: NewWolfErrors = {};
  if (!NAME.test(v.name.trim())) e.name = "Use lowercase letters, digits and dashes, starting with a letter or digit.";
  if (!v.machine) e.machine = "Pick a machine.";
  if (!v.domain) e.domain = "Pick a domain.";
  if (!v.model) e.model = "Pick a model.";
  return e;
}

/** A hub 400 names the bad field (`details.field`, or `field`): show it under that input; anything else is a general message. */
export function mapNewWolfError(e: { message: string; details?: Record<string, unknown> }): { field?: NewWolfField; message: string } {
  const f = e.details?.field;
  return typeof f === "string" && (FIELDS as readonly string[]).includes(f) ? { field: f as NewWolfField, message: e.message } : { message: e.message };
}

/** The model new wolves start on (the catalog's default), else the first Anthropic model. */
export function defaultModelId(models: ModelRow[]): string {
  const a = models.filter((m) => m.provider === "anthropic");
  return (a.find((m) => m.default) ?? models.find((m) => m.default && m.provider === "anthropic") ?? a[0])?.id ?? "";
}

export const newWolfMutation = (api: Api): MutationDef<NewWolfInput, unknown> => ({
  mutationFn: async (v) => {
    const cur = await api.pack.get();
    return api.wolves.create({ body: { name: v.name.trim(), machine: v.machine, domain: v.domain, model: v.model } }, { ifMatch: cur.etag });
  },
  invalidate: () =>
    [
      ["pack", "wolves"],
      ["pack", "machines"],
      ["pack", "health"],
    ] as QueryKey[],
});

export function useCreateWolf() {
  return useServiceMutation(newWolfMutation(useRuntime().client.api));
}
