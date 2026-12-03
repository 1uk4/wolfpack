import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; callId: string; qid: string }> }): Promise<Response> {
	const { id, callId, qid } = await ctx.params;
	return threadApi().bindCardText({ id }, callId, qid, req);
}
