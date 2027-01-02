import { channel } from "node:diagnostics_channel";
import { defineExtension, GenerationTask, hook, LiveDoc } from "@earendil-works/pi-durable";

const requests = channel("wolfpack:wolf.model");

export const requestMarkExtension = defineExtension({
  name: "wolfd-request-mark",
  hooks: [
    hook(GenerationTask, {
      beforeRequest: async (_request, api, context) => {
        if (!requests.hasSubscribers) return undefined;
        try {
          const live = await api.snapshot(LiveDoc, api.conversationId, context);
          const inputs = live?.run?.inputs.map(Number) ?? [];
          requests.publish({ conversation: String(api.conversationId), inputs, attempt: live?.generation?.attempt ?? 1 });
        } catch {}
        return undefined;
      },
    }),
  ],
});
