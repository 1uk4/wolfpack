/**
 * The hub as wolfd services see it. Services import this interface only; `adapters/hub.ts` builds it on `@wolfpack/client/glue`.
 * Only the methods wolfd uses today. Types only; the two type imports below are the SDK's own contract types (no runtime import).
 */
import type { V1Api } from "@wolfpack/client";
import type { ActivityEvent } from "@wolfpack/protocol";

export interface HubTarget {
  url: string;
  token: string;
}

export interface ApprovedRequest {
  /** Absent for a direct graduation (`work-graduated`): no request exists. */
  requestId?: string;
  itemId: string;
  kind: "graduate" | "archive" | "reassign";
  status: "approved";
  domain?: string;
}

interface WorkHubConfig {
  endpoint?: string;
  token?: string;
  perWolf?: boolean;
}

export interface HubPort extends Pick<
  typeof import("@wolfpack/client/node"),
  "packStateDir" | "wolvesDir" | "runDir" | "baseHealth" | "createLagMonitor" | "stampedVersion" | "localRequestRefusal"
> {
  /** The hub behind this wolf (WOLFPACK_HUB_URL/TOKEN, else the Work endpoint with the Work token). */
  targetFrom(env: NodeJS.ProcessEnv, work?: { endpoint?: string; token?: string }): HubTarget | undefined;
  /** The hub's work API for readers and notes; undefined when unconfigured. */
  work(work: WorkHubConfig, timeoutMs: number, wolf?: string): V1Api | undefined;
  /** Follows `/v1/events` (approvals, graduations, instruction changes); returns the stop function. */
  watchApprovals(
    target: HubTarget,
    onApproved: (r: ApprovedRequest) => void | Promise<void>,
    log?: (l: string) => void,
    opts?: {
      retryMs?: number;
      onInstructionsChanged?: (ev: { workspace: string; name: string; revision: number; deleted: boolean }) => void;
      onPackSkillsChanged?: () => void;
    },
  ): () => void;
  /** Whether the hub refused a request as invalid (for example a field an older hub does not know). */
  isInvalidRequest(e: unknown): boolean;
  /** Pushes pooled observations for one work item (`POST /v1/work/:id/observations`). */
  postObservations(
    target: HubTarget,
    workId: string,
    wolf: string,
    observations: { id: string; content: string; timestamp: string; work: string; feature?: string }[],
  ): Promise<void>;
  /** One batch to `POST /v1/activity`; see glue for the status contract. */
  publishActivity(target: HubTarget, events: ActivityEvent[], o: { timeoutMs: number; fetch?: typeof fetch }): Promise<{ ok: boolean; status: number }>;
}
