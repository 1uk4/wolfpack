import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; diagramId: string }> }): Promise<Response> {
	const { id, diagramId } = await ctx.params;
	return threadApi().diagram({ id }, diagramId);
}
