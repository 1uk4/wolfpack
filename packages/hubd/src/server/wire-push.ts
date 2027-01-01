import { join } from "node:path";
import { createPushFiles } from "../ports/push-files.js";
import type { createNeedsYou } from "../services/activity/needs-you.js";
import type { TokenStore } from "../services/auth/auth.js";
import { createPushNotifier } from "../services/push/notifier.js";
import { createPushStore } from "../services/push/store.js";
import { fetchTransport, type PushTransport } from "../services/push/webpush.js";

export interface WirePushDeps {
  dataDir: string;
  needsYou: ReturnType<typeof createNeedsYou>;
  tokens: TokenStore;
  now?: () => number;
  transport?: PushTransport;
}

export async function wirePush(d: WirePushDeps) {
  const log = (m: string) => console.error(m);
  const store = await createPushStore(createPushFiles(join(d.dataDir, "push")), log);
  const notifier = createPushNotifier({
    store,
    // Every subscriber is a console or browser token, which reads all of needs-you; only the message text differs.
    read: (hideMessageText, since) => d.needsYou.read({ all: true, hideMessageText }, { limit: Number.MAX_SAFE_INTEGER, include: "tool_call" }, since),
    devices: () => new Map(d.tokens.list().map((t) => [t.id, { owner: !!t.isOwner }])),
    transport: d.transport ?? fetchTransport,
    now: d.now ?? Date.now,
    log,
  });
  return { store, notifier };
}
export type HubPush = Awaited<ReturnType<typeof wirePush>>;
