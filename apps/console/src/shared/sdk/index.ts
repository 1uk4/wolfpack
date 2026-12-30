// Types of the SDK client the console reaches the hub through (`@wolfpack/client/browser`). Row types come from the client's own answers, so a change
// on the wire shows up here as a type error, not as a silent `undefined`.
import type { BrowserClient } from "@wolfpack/client/browser";

export type Api = BrowserClient["api"];
/** The answer type of one SDK call. */
export type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;
export type PresenceView = Answer<Api["presence"]["get"]>;
export type MachineListView = Answer<Api["machines"]["list"]>;
export type WolfListView = Answer<Api["wolves"]["list"]>;
export type PackHealthView = Answer<Api["pack"]["health"]>;
export type DeviceListView = Answer<Api["identity"]["listTokens"]>;
export type UpdatesView = Answer<Api["updates"]["get"]>;
export type WorkListPage = Answer<Api["work"]["list"]>;
export type WorkRow = WorkListPage["items"][number];
export type WorkItemView = Answer<Api["work"]["get"]>;
export type WorkRecordView = Answer<Api["work"]["getRecord"]>;
export type ApprovalList = Answer<Api["work"]["listRequests"]>;
export type ApprovalRow = Exclude<ApprovalList["requests"][number], { kind: "tool_call" }>;
export type GraduationView = Answer<Api["work"]["graduationStatus"]>;
export type DirectGraduateView = Answer<Api["work"]["graduateDirect"]>;
export type DirectGraduateBody = Parameters<Api["work"]["graduateDirect"]>[0]["body"];
