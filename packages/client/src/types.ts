/**
 * Wire types are owned by @wolfpack/protocol; re-exported here so SDK
 * consumers keep a single import site. SDK-level types stay local.
 */
import type {
  Actor,
  AnyThreadSummary,
  PutThreadFocusBody,
  ThreadFocus,
  ThreadPatch,
  ThreadContext,
  ThreadSettings,
  ThreadSettingsResponse,
  CreateThreadBody,
  LedgerEntry,
  CardAnswers,
  PendingCard,
  Attachment,
  AttachmentRef,
  ConsolidateResponse,
  ConsolidateAnswer,
  KbEntryDetail,
  KbGraph,
  MemoryEvent,
  MemoryStatus,
  MemoryObservations,
  MemoryTopics,
  KeepLocalResponse,
  MemoryTree,
  MemoryNodeObservations,
  WolfEvent,
  HubEvent,
  MemoryTopic,
  PromoteResponse,
  SubmitAck,
  ThreadDetail,
  ThreadEvent as ProtocolThreadEvent,
  ThreadSummary,
  SubagentSummary,
  WhenBusy,
  WolfSummary,
  WorkRecordResponse,
  WorkListResponse,
  WorkItemResponse,
  WorkspaceStatus,
  WorkspaceBranches,
  ThreadGit,
  ThreadCost,
  KbActivityResponse,
  GraduationJob,
  GraduationObservations,
  GraduationStatus,
  DeviceList,
  MintPairingCodeResponse,
  PromptView,
  HubSettings,
  WolfSettingsView,
  RevealResponse,
  RestartResponse,
} from "@wolfpack/protocol";
export type { Device, DeviceList, MintPairingCodeResponse } from "@wolfpack/protocol";

export type {
  Actor,
  Attachment,
  LedgerEntry,
  LedgerKind,
  LedgerParty,
  SubagentState,
  AttachmentRef,
  SubmitAck,
  ThreadDetail,
  ThreadMessage,
  ThreadObject,
  ThreadToolCall,
  ThreadSummary,
  SubagentSummary,
  AnyThreadSummary,
  ThreadWorkspace,
  WhenBusy,
  WolfSummary,
  WorkspaceStatus,
  WorkspaceBranches,
  ThreadGit,
  ThreadCost,
} from "@wolfpack/protocol";

/**
 * The event union as the SDK surfaces it: protocol events minus `snapshot`
 * (the in-process client never resends baselines) and with `actor` optional,
 * so consumers that build or ignore actor keep compiling. The mock always sets it.
 */
export type ThreadEvent = ProtocolThreadEvent extends infer E
  ? E extends { type: "snapshot" }
    ? never
    : E extends unknown
      ? Omit<E, "actor"> & { actor?: Actor }
      : never
  : never;
/** A snapshot baseline frame (see {@link WatchOptions.onSnapshot}). */
export type SnapshotEvent = Extract<ProtocolThreadEvent, { type: "snapshot" }>;
export type ThreadEventType = ThreadEvent["type"];

export type { PromptView, HubSettings, WolfSettingsView, RevealResponse, RestartResponse } from "@wolfpack/protocol";
export type {
  ThreadContext,
  CreateThreadBody,
  ThreadSettings,
  ThreadSettingsPatch,
  ThreadPatch,
  ThreadFocus,
  PutThreadFocusBody,
  ThreadSettingsResponse,
  ThreadTier,
} from "@wolfpack/protocol";
export type { WolfEvent, WolfEventType, HubEvent, HubEventType, CardOutcome } from "@wolfpack/protocol";
export type {
  Card,
  CardAnswers,
  CardClosed,
  CardField,
  CardFieldAnswer,
  CardFieldKind,
  ConfirmFieldAnswer,
  MultiFieldAnswer,
  TextFieldAnswer,
  CardOption,
  CardBrief,
  PendingCard,
  ThreadStatus,
} from "@wolfpack/protocol";
export type {
  ConsolidateResponse,
  ConsolidateAnswer,
  ConsolidateStartedResponse,
  LastConsolidate,
  PromoteResponse,
  MemoryEvent,
  MemoryEventType,
  MemoryTarget,
  MemoryStatus,
  MemoryTopic,
  MemoryTopicRef,
  MemoryObservation,
  MemoryObservations,
  MemoryTopics,
  MemoryTopicRow,
  KeepLocalResponse,
  MemoryTree,
  MemoryNodeObservations,
  BoundWork,
  MemoryState,
  MemoryPoolStatus,
  LastPromote,
  WorkRecordResponse,
  WorkItemResponse,
  GraduationPreview,
  GraduationContribution,
  GraduationResult,
  GraduationJob,
  GraduationJobKind,
  GraduationStatus,
  GraduationObservations,
  WorkListResponse,
  WorkListItem,
  SweepOutcome,
} from "@wolfpack/protocol";
/** Query of the hub KB activity route: `since` 7d|30d|all|ISO (default 30d), `before` cursor, `limit` 1..200 (default 50), `domain`. */
export type { ActivityHistoryQuery, ActivityHistoryPage, ActivityHistoryRowWire as ActivityHistoryRow } from "@wolfpack/protocol";
import type { ActivityHistoryQuery, ActivityHistoryPage } from "@wolfpack/protocol";
/** Body of POST /v1/activity: `events` are sent as given (the hub validates each one and drops the bad ones). */
/** `status` is the HTTP status for a posted batch or one of 401, 403, 404 (an old hub without the route, or a token that may not publish); any other failure throws. `accepted` and `dropped` are present on 202. */
export type { KbActivityResponse, KbActivityChange, KbDecision, KbDecisionOutcome, HubSweepDecision } from "@wolfpack/protocol";
export type { KbGraph, KbGraphNode, KbGraphEdge, KbEntryDetail, KbNodeKind, KbEdgeKind } from "@wolfpack/protocol";

export type WolfStatus = WolfSummary["status"];
export type ThreadKind = ThreadSummary["kind"];
