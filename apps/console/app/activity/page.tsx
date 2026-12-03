import { Suspense } from "react";
import { ActivityHistory } from "@/components/activity/activity-history";

export const dynamic = "force-dynamic";

/** The hub's activity history (work-wolfpack-vIPcNeB). Reached by URL and from a graph node's "History" link; the new nav is F16's. */
export default function ActivityPage() {
	return (
		<div className="h-full overflow-y-auto">
			<Suspense fallback={null}>
				<ActivityHistory />
			</Suspense>
		</div>
	);
}
