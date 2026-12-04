// Work's route helpers: the manifest publishes them as `links`, and Work's own views build their addresses with them too.
// Other systems link to work through these only, never by writing "#/work?id=" themselves.
import { hashRoute } from "../../shared/manifest";

export const workLinks = {
	index: (): string => hashRoute("/work"),
	/** One item: `#/work?id=work-wolfpack-AbC1234`. */
	item: (id: string): string => hashRoute("/work", { id }),
	/** The list of one workspace (`#/work?workspace=wolfpack`). */
	list: (workspace: string): string => hashRoute("/work", { workspace }),
	/** The pending approval requests. */
	approvals: (): string => hashRoute("/work", { tab: "approvals" }),
};
