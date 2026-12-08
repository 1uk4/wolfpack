import { branchesApi } from "@/src/server";

export const dynamic = "force-dynamic";

/** The branch tree of each named workspace, relayed through the hub. src/server/pack/branches-api.ts. */
export function GET(req: Request): Promise<Response> {
	return branchesApi().get(req);
}
