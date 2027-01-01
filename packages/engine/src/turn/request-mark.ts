import { channel } from "node:diagnostics_channel";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";

const requests = channel("wolfpack:wolf.model");

export const requestMarkExtension = defineExtension({
  name: "wolfd-request-mark",
  hooks: [
    hook(GenerationTask, {
      beforeRequest: (_request, api) => {
        if (requests.hasSubscribers) requests.publish({ conversation: String(api.conversationId) });
        return undefined;
      },
    }),
  ],
});
