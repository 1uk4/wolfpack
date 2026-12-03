import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

export async function PUT(req: Request, ctx: { params: Promise<{ id: string; callId: string; page: string }> }): Promise<Response> {
	const { id, callId, page } = await ctx.params;
	return threadApi().saveCardPage({ id }, callId, page, req);
}
