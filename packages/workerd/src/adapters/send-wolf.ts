import { WolfSendResultSchema, type WolfSendArgs, type WolfSendResult } from "@wolfpack/protocol";
import { postJson } from "./socket.js";

/** Hand a send key's message to a wolf's wolfd (`url` undefined: not online). Never rejects, so no error can carry the text. */
export async function sendToWolf(url: string | undefined, a: WolfSendArgs): Promise<WolfSendResult> {
  if (!url) return { outcome: "unavailable" };
  try {
    return WolfSendResultSchema.parse(await postJson(url, `/v1/wolves/${encodeURIComponent(a.wolf)}/send`, a, 12_000));
  } catch (e) {
    // Only the router's own 404 means an old wolfd; any other failure may pass.
    return { outcome: (e as Error).message.startsWith("wolfd answered 404: no route ") ? "unsupported" : "unavailable" };
  }
}
