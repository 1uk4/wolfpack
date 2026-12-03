"use client";
import { Shell } from "../../src/shared/shell/shell";
import { systems } from "../systems";

// One page: every route is a hash address (#/work), resolved inside the shell. No server route is needed.
export default function Page() {
	return <Shell systems={systems} />;
}
