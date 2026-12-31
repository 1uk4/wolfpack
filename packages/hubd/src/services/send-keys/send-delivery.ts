/** Hands a send key's message to the wolf's machine as `wolf.send` (work-wolfpack-ojSjYN3). */
import { WolfSendResultSchema, type CommandResponse, type SendResponse, type WolfSendArgs, type WolfSendResult } from "@wolfpack/protocol";

export interface SendDeliveryDeps {
  hostOf: (wolf: string) => string | undefined;
  run: (host: string, req: { kind: "wolf.send"; args: WolfSendArgs }) => Promise<{ status: number; body: CommandResponse }>;
}

export function createSendDelivery(d: SendDeliveryDeps) {
  async function attempt(args: WolfSendArgs): Promise<WolfSendResult["outcome"]> {
    const host = d.hostOf(args.wolf);
    if (host === undefined) return "unavailable";
    const { body } = await d.run(host, { kind: "wolf.send", args });
    if (!body.ok) return body.code === "not_sent_unsupported" ? "unsupported" : "unavailable";
    const r = WolfSendResultSchema.safeParse(body.data);
    return r.success ? r.data.outcome : "unavailable";
  }
  return {
    async submit(_keyId: string, args: WolfSendArgs): Promise<SendResponse> {
      return { accepted: (await attempt(args)) === "accepted", waiting: false };
    },
  };
}
export type SendDelivery = ReturnType<typeof createSendDelivery>;
