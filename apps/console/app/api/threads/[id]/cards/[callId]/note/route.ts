import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, ctx: { params: Promise<{ id: string; callId: string }> }): Promise<Response> {
	const { id, callId } = await ctx.params;
	return threadApi().putCardNote({ id }, callId, req);
}
