import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; attachmentId: string }> }): Promise<Response> {
	const { id, attachmentId } = await ctx.params;
	return threadApi().attachment({ id }, attachmentId);
}
