import { activityHistoryApi } from "@/src/server";

export const dynamic = "force-dynamic";

/** The hub's activity history for the Activity page. src/server/pack/activity-history-api.ts. */
export function GET(req: Request): Promise<Response> {
	return activityHistoryApi().get(req);
}
