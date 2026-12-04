// Providers a ThreadPage needs: a runtime whose SDK client answers the status row (no children, no worktree, no cost) and a QueryClient. Import after the test installed its DOM globals.
import React, { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";

const { RuntimeProvider } = await import("../../src/shared/app/app.tsx");
const { createQueryClient } = await import("../../src/shared/query/query-client.ts");
const { V1ClientError } = await import("@wolfpack/client/browser");

const runtime = {
	client: { api: { threads: { children: async () => [], git: async () => ({ worktree: null }), cost: async () => { throw new V1ClientError("not_found", "none"); } } } },
} as never;
export const ThreadProviders = ({ children }: { children: ReactNode }) => {
	// A fresh cache per mount, so one test never reads another's children.
	const [queries] = useState(() => createQueryClient({ queries: { retry: false, gcTime: 0 } }));
	return <RuntimeProvider runtime={runtime}><QueryClientProvider client={queries}>{children}</QueryClientProvider></RuntimeProvider>;
};
