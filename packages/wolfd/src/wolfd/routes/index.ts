import type { RouteDef } from "./router.js";
import { cardsRoutes } from "./cards.js";
import { graduationRoutes } from "./graduation.js";
import { kbRoutes } from "./kb.js";
import { memoryRoutes } from "./memory.js";
import { messagesRoutes } from "./messages.js";
import { settingsRoutes } from "./settings.js";
import { streamsRoutes } from "./streams.js";
import { threadMetaRoutes } from "./thread-meta.js";
import { threadsRoutes } from "./threads.js";
import { wolvesRoutes } from "./wolves.js";
import { workRoutes } from "./work.js";
import { workspaceRoutes } from "./workspace.js";

/** Every route wolfd serves; each family lives in its module. */
export function allRouteDefs(): RouteDef[] {
  return [
    ...settingsRoutes(),
    ...wolvesRoutes(),
    ...cardsRoutes(),
    ...threadsRoutes(),
    ...threadMetaRoutes(),
    ...messagesRoutes(),
    ...streamsRoutes(),
    ...workspaceRoutes(),
    ...memoryRoutes(),
    ...workRoutes(),
    ...graduationRoutes(),
    ...kbRoutes(),
  ];
}
