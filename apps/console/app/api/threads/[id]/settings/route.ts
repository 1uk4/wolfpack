import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
	const { id } = await ctx.params;
	return threadApi().getSettings({ id });
}

export async function PUT(req: Request, ctx: Ctx): Promise<Response> {
	const { id } = await ctx.params;
	return threadApi().putSettings({ id }, req);
}
