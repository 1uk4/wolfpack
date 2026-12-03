import { threadApi } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	return threadApi().children({ id }, { all: new URL(req.url).searchParams.get("all") === "1" });
}
