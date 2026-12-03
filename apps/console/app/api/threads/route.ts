import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/threads?wolf=<name>[&all=1]: that wolf's threads. */
export async function GET(req: Request): Promise<Response> {
	const url = new URL(req.url);
	const wolf = url.searchParams.get("wolf");
	if (!wolf) return Response.json({ error: "wolf is required" }, { status: 400 });
	return threadApi().threads(wolf, { all: url.searchParams.get("all") === "1" });
}

/** POST /api/threads?wolf=<name>: open a thread (home or feature). */
export async function POST(req: Request): Promise<Response> {
	const wolf = new URL(req.url).searchParams.get("wolf");
	if (!wolf) return Response.json({ error: "wolf is required" }, { status: 400 });
	return threadApi().createThread(wolf, req);
}
