import type { RouteDef } from "./router.js";
import { cardsRoutes } from "./cards.js";
import { graduationRoutes } from "./graduation.js";
import { kbRoutes } from "./kb.js";
import { keysRoutes, type KeysRouteOptions } from "./keys.js";
import { limitsRoutes } from "./limits.js";
import { loopsRoutes } from "./loops.js";
import { wolfMessageRoutes } from "./wolf-messages.js";
import { memoryRoutes } from "./memory.js";
import { messagesRoutes } from "./messages.js";
import { settingsRoutes } from "./settings.js";
import { skillsRoutes } from "./skills.js";
import { streamsRoutes } from "./streams.js";
import { threadMetaRoutes } from "./thread-meta.js";
import { threadsRoutes } from "./threads.js";
import { usageRoutes } from "./usage.js";
import { wolvesRoutes } from "./wolves.js";
import { workRoutes } from "./work.js";
import { workspaceRoutes } from "./workspace.js";

/** Every route wolfd serves; each family lives in its module. */
export function allRouteDefs(o: { env?: NodeJS.ProcessEnv; keysFetch?: KeysRouteOptions["fetch"] } = {}): RouteDef[] {
  // The local key routes exist only on a wolfd started by `wolfpack up` (WOLFPACK_LOCAL_KEYS_FILE); a hub-attached wolfd never serves them.
  const keysFile = o.env?.WOLFPACK_LOCAL_KEYS_FILE?.trim();
  return [
    ...(keysFile
      ? keysRoutes({
          file: keysFile,
          ...(o.keysFetch ? { fetch: o.keysFetch } : {}),
        })
      : []),
    ...settingsRoutes(),
    ...skillsRoutes(),
    ...wolvesRoutes(),
    ...cardsRoutes(),
    ...threadsRoutes(),
    ...threadMetaRoutes(),
    ...messagesRoutes(),
    ...streamsRoutes(),
    ...workspaceRoutes(),
    ...memoryRoutes(),
    ...workRoutes(),
    ...usageRoutes(),
    ...limitsRoutes(),
    ...loopsRoutes(),
    ...wolfMessageRoutes(),
    ...graduationRoutes(),
    ...kbRoutes(),
  ];
}
