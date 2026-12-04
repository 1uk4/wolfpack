// The registry of services whose `events` table the bridge applies. B2 adds one line per migrated system (added lines only).
import type { ServiceEvents } from "./event-bridge";
import { graphEvents } from "../../systems/graph/service";
import { frameEvents } from "./frame-service";
import { needsYouEvents } from "./needs-you-service";
import { knowledgeEvents } from "../../systems/knowledge/service";
import { packEvents } from "../../systems/pack/service";
import { updatesEvents } from "../../systems/updates/service";
import { workEvents } from "../../systems/work/service";
import { events as threadEvents } from "../../systems/thread/service";

export const SERVICE_EVENTS: readonly ServiceEvents[] = [
	workEvents,
	updatesEvents,
	packEvents,
	knowledgeEvents,
	graphEvents,
	needsYouEvents,
	frameEvents,
	threadEvents,
];
