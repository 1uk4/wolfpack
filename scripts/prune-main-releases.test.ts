import { describe, expect, it } from "vitest";
import { selectPrunable } from "./prune-main-releases.mjs";

const pre = (tag: string) => ({ tag, isPrerelease: true });

describe("selectPrunable", () => {
	it("keeps the newest 3 main pre-releases per component, ordering numerically", () => {
		const rel = [1, 2, 3, 4, 10].map((n) => pre(`hubd/v0.1.2-main.${n}`));
		rel.push(pre("hubd/v0.1.1-main.99"), pre("console/v0.1.0-main.1"));
		expect(selectPrunable(rel)).toEqual(["hubd/v0.1.1-main.99", "hubd/v0.1.2-main.1", "hubd/v0.1.2-main.2"]);
	});

	it("never selects stable, non-prerelease or manifest-referenced tags", () => {
		const rel = [1, 2, 3, 4, 5].map((n) => pre(`wolfd/v0.2.0-main.${n}`));
		rel.push({ tag: "wolfd/v0.1.0", isPrerelease: true }, { tag: "wolfd/v0.0.9-main.1", isPrerelease: false });
		expect(selectPrunable(rel, { protectedTags: ["wolfd/v0.2.0-main.1"] })).toEqual(["wolfd/v0.2.0-main.2"]);
	});
});
