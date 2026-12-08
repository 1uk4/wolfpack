import { packGraphApi } from "@/src/server";

export const dynamic = "force-dynamic";

/** The hub's pack structure graph plus live threads. src/server/pack/graph-api.ts. */
export function GET(req: Request): Promise<Response> {
	return packGraphApi().get(req);
}
