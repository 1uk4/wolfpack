import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
	const { id } = await ctx.params;
	return threadApi().compact({ id }, req);
}
