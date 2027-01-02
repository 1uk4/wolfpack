/** Reports the model calls that write compaction summaries: pi-durable's only use of `completeSimple`, and it stores no entry for them. */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { ProviderDoc, type Harness } from "@earendil-works/pi-durable";
import type { WolfEngineOptions } from "./engine.js";

export function reportSummaryCalls(
  models: Models,
  harness: () => Harness,
  report: NonNullable<WolfEngineOptions["onSummaryCall"]>,
  onError: WolfEngineOptions["onReport"],
): Models {
  const conversationOf = async (sessionId: string | undefined) => {
    for (const { record } of (await harness().inspect(BACKGROUND_CONTEXT)).tasks) {
      if (record.kind !== "pi.compaction") continue;
      const provider = await harness().snapshot(ProviderDoc, record.conversationId, BACKGROUND_CONTEXT);
      if (provider?.sessionId === sessionId) return String(record.conversationId);
    }
    return undefined;
  };
  const completeSimple: Models["completeSimple"] = async (model, context, options) => {
    const message = await models.completeSimple(model, context, options);
    try {
      const conversationId = await conversationOf(options?.sessionId).catch((e) => void onError?.(e));
      report(conversationId ?? undefined, message);
    } catch (e) {
      onError?.(e);
    }
    return message;
  };
  return new Proxy(models, {
    get(target, key) {
      if (key === "completeSimple") return completeSimple;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
