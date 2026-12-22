import type { ExecutorHealth, TicketLocale } from "./ticketMachines";
import { MACHINE_HEALTH_POLL_MS, SERVER_MOVE_POLL_MS, WORK_MOVE_POLL_MS } from "./machines/config";
import { serverMoveActive } from "./machines/logic/serverMove";
import { machineUpdateInProgress } from "./machines/machineUpdateStatus";
import { queryOptions } from "@tanstack/svelte-query";
import { fetchJson, PlannerFetchError } from "./api";
import { resourceQuery, type ResourceQueryData } from "./resourceVersions/query";
import type { ConversationStartValues } from "./conversation/wire";
import { backendQuery } from "./conversation/backendQuery";
import { recordedUsagePath, type RecordedUsage, type RecordedUsageRead, type UsageSummaryInput } from "./conversation/recordedUsageWire";
import { readDrivers } from "./drivers/read";
import type { DriversResponse } from "./drivers/contracts";
import type { WorkerTypesResponse } from "./lifecycle";
import type {
  ChiefPageSettings,
  EmployeeConfigurationSnapshot,
  NotificationSettingsResponse,
  ProjectsResponse,
  SkillsHomeResponse,
  ManagersResponse,
  ManagerWorkspace,
  ManagerWorkspaceContent,
  TicketDetail,
  WorkerManagementDetail,
  WorkersResponse
} from "./types";

const PROPOSAL_MESSAGE_POLL_MS = 5_000;
type ProposalMessages = { messages: import("../../../server/proposal_editor/contracts").ProposalMessage[] };

type ChiefConversationReference = {
  conversation_id: string | null;
};

// Every server resource that follows the change stream, in one place: its query
// key and the API path it comes from. A screen names the resource it needs and
// gets both. Model lists share ordinary query entries and explicit Refresh.
export function jsonQuery<T>(queryKey: readonly unknown[], path: string) {
  return resourceQuery<T>(queryKey, path);
}

export function versionedJsonQuery<T>(queryKey: readonly unknown[], path: string) {
  return resourceQuery<T>(queryKey, path, true);
}

/** Whether a single-type manifest read failed because the type is not installed.
 *
 * The whole-list read answered this by absence from the list. The single-type read
 * answers it with the canonical not-found, and a screen that treats that as an ordinary
 * failure would replace a precise sentence about an unknown Worker type with a generic
 * one. */
export function manifestWorkerTypeIsUnknown(error: unknown): boolean {
  return error instanceof PlannerFetchError && (error.status === 404 || error.code === "not_found");
}

export const queries = {
  workMoves: () => jsonQuery<import("../../../server/work_moves/contracts").WorkMoveStatus>(["work-moves"], "/api/work-moves"),
  workMoveOperations: () => ({
    ...versionedJsonQuery<import("../../../server/work_moves/contracts").WorkMoveOperationsResponse>(["work-move-operations"], "/api/work-moves/operations"),
    refetchInterval: (state: {state: {data?: {body: import("../../../server/work_moves/contracts").WorkMoveOperationsResponse}}}) =>
      state.state.data?.body.operations.some(operation => operation.finished_at_ms === null) ? WORK_MOVE_POLL_MS : false
  }),
  // No revision: its worker counts come from the conversation system, which a revision cannot
  // read. It needs no timer either. Presence moves announce a change (server/executor/home_presence.ts),
  // so the change check reads it again then, as it does after any other change.
  machines: () => ({...jsonQuery<import("./machines/contracts").MachinesResponse>(["machines"], "/api/machines"), retry: false}),
  schedules: () => jsonQuery<import("../../../server/schedules/contracts").ScheduleGroup[]>(["schedules"], "/api/schedules"),
  devices: () => ({...jsonQuery<import("../../../server/devices/contracts").DevicesView>(["devices"], "/api/devices"), retry: false}),
  // The latest move of the server. The change signal can be held during the pause, so an
  // active run also polls; a settled one follows the change stream alone.
  serverMove: () => {
    const query = jsonQuery<import("./machines/contracts").ServerMoveResponse>(["server-move"], "/api/server-move");
    return {...query, retry: false,
      refetchInterval: (state: {state: {data?: {body: import("./machines/contracts").ServerMoveResponse}}}) =>
        serverMoveActive(state.state.data?.body.move) ? SERVER_MOVE_POLL_MS : false};
  },
  // The driver list changes only with a release, so it does not follow the change stream.
  drivers: () => queryOptions<DriversResponse>({
    queryKey: ["drivers"], queryFn: readDrivers, staleTime: Infinity, retry: false,
    meta: { followsChangeStream: false }
  }),
  backends: (refresh = false) => backendQuery(["backends"], undefined, refresh),
  ticketBackends: (ticketId: string, machineId: string | undefined, locale: TicketLocale | undefined,
    values: ConversationStartValues | null | undefined, refresh = false) =>
    backendQuery(["ticket", ticketId, "backends", machineId, locale, values?.workspace_folder, values?.workspace_path_policy], ticketId, refresh),
  // No revision: health comes from the executor's presence service, which can read the database
  // itself and so cannot answer inside the revision check's read. It needs no timer: presence
  // moves announce a change (server/executor/home_presence.ts), and the change check reads it
  // again then. Only a Mac update in progress reports its phases without one, so it polls then.
  executorHealth: (machineId: string) => ({
    ...jsonQuery<ExecutorHealth>(["executor-health", machineId],
      `/api/executor/health?machine_id=${encodeURIComponent(machineId)}`),
    refetchInterval: (state: {state: {data?: {body: ExecutorHealth}}}) =>
      machineUpdateInProgress(state.state.data?.body.update) ? MACHINE_HEALTH_POLL_MS : false,
    retry: false
  }),

  // The update status drives the shell's own card, so an old one is never shown from a saved session.
  // No revision: the status is built from the update service's own reads, which cannot run
  // inside the revision check's read. The change check reads it again after each change.
  updates: () => ({
    ...jsonQuery<import("./updates/contracts").UpdateStatus>(["updates"], "/api/updates"),
    meta: { resourceBody: true, savedForNextLaunch: false }
  }),
  // Usage by account. Its revision covers the running refresh, so each account settles on screen
  // as its machines answer.
  usageAccounts: () => ({
    ...versionedJsonQuery<import("./usage/usageAccounts").UsageAccounts>(["usage-accounts"], "/api/conversation/usage/accounts"),
    retry: false
  }),
  // Recorded usage of one window. Its revision moves as each machine answers. A page opens the
  // window first: only that and Refresh start transcript scans, never this read.
  recordedUsage: (input: UsageSummaryInput) => ({
    ...versionedJsonQuery<RecordedUsage>(["recorded-usage", input], recordedUsagePath(input)),
    select: (result: ResourceQueryData<RecordedUsage>): RecordedUsageRead => ({ ...result.body, window: input }),
    retry: false
  }),
  projects: () => versionedJsonQuery<ProjectsResponse>(["projects"], "/api/projects?detail=full"),
  avatars: () => versionedJsonQuery<import("../../../server/managers/contracts").AvatarsResponse>(["avatars"], "/api/avatars"),
  reviewQueue: () => versionedJsonQuery<import("../../../server/navigation/views/review_queue_contracts").ReviewQueueResponse>(["review-queue"], "/api/review/queue"),
  managers: () => jsonQuery<ManagersResponse>(["managers"], "/api/managers?detail=full"),
  archivedManagers: () => jsonQuery<ManagersResponse>(["managers", "archived"], "/api/managers?detail=full&archived=true"),
  managerWorkspaceContent: (itemId: string) =>
    versionedJsonQuery<ManagerWorkspaceContent>(
      ["manager", itemId, "workspace-content"],
      `/api/managers/${encodeURIComponent(itemId)}/workspace-content`
    ),
  managerWorkspace: (itemId: string) =>
    jsonQuery<ManagerWorkspace>(
      ["manager", itemId, "workspace"],
      `/api/managers/${encodeURIComponent(itemId)}/workspace`
    ),
  // Only the title, for a chat row that names a Ticket or a Manager.
  ticketTitle: (ticketId: string) =>
    versionedJsonQuery<{ title: string }>(["ticket", ticketId, "title"], `/api/tickets/${encodeURIComponent(ticketId)}/title`),
  managerTitle: (itemId: string) =>
    versionedJsonQuery<{ title: string }>(["manager", itemId, "title"], `/api/managers/${encodeURIComponent(itemId)}/title`),
  managerLaunchDefaults: () =>
    jsonQuery<EmployeeConfigurationSnapshot>(["manager-launch-defaults"], "/api/managers/launch-defaults"),
  managerConversationStartValues: (itemId: string) =>
    jsonQuery<ConversationStartValues>(
      ["manager", itemId, "conversation-start-values"],
      `/api/managers/${encodeURIComponent(itemId)}/conversation/start-values`
    ),
  // An owner's artifacts: one entry, so a change check watches one folder, and the file count.
  artifactCatalogSummary: (kind: import("./catalogs/artifacts").ArtifactOwnerKind, id: string) =>
    jsonQuery<import("./catalogs/artifacts").ArtifactDirectoryPage>(["artifact-catalog-summary", kind, id],
      `/api/artifact-catalog/${kind}/${encodeURIComponent(id)}?limit=1`),
  artifactCatalogCount: (kind: import("./catalogs/artifacts").ArtifactOwnerKind, id: string) => ({
    ...jsonQuery<{ files: number; truncated?: boolean }>(["artifact-catalog-count", kind, id],
      `/api/artifact-catalog/${kind}/${encodeURIComponent(id)}?count=files`),
    meta: { resourceBody: true, followsChangeStream: false }
  }),
  workspaceTicket: (ticketId: string) =>
    versionedJsonQuery<import("./ticketWorkspace/contracts").WorkspaceTicket>(["ticket", ticketId, "workspace"], `/api/tickets/${encodeURIComponent(ticketId)}/workspace`),
  workspaceTicketField: (ticketId: string, field: string) =>
    versionedJsonQuery<import("./ticketWorkspace/contracts").WorkspaceFieldBody>(["ticket", ticketId, "workspace", "field", field], `/api/tickets/${encodeURIComponent(ticketId)}/workspace/fields/${encodeURIComponent(field)}`),
  ticket: (ticketId: string) =>
    jsonQuery<TicketDetail>(["ticket", ticketId], `/api/tickets?detail=full&id=${encodeURIComponent(ticketId)}`),
  reviewProposal: (item: import('./types').NavigationReviewProposalItem) =>
    versionedJsonQuery<import("./ticketWorkspace/contracts").WorkspaceTicket>(["ticket",item.ticket_id,"proposal",item.field,item.proposal_field,item.waiting_since,item.proposal_id],
      `/api/tickets/${encodeURIComponent(item.ticket_id)}/workspace`),
  // What a conversation started right now would run on, for each owner that starts one.
  // It follows the change stream because the owner can change it: Config sets the
  // Chief's, and a Ticket's own last-chosen values move when its worker is talked to.
  ticketConversationStartValues: (ticketId: string) =>
    versionedJsonQuery<ConversationStartValues>(
      ["ticket", ticketId, "conversation-start-values"],
      `/api/tickets/${encodeURIComponent(ticketId)}/conversation/start-values`
    ),
  chiefSettings: () =>
    versionedJsonQuery<ChiefPageSettings>(
      ["chief", "settings"], "/api/workers/chief-of-staff/settings"
    ),
  chiefConversationStartValues: () =>
    versionedJsonQuery<ConversationStartValues>(
      ["chief", "conversation-start-values"],
      "/api/chief/conversation/start-values"
    ),
  chiefConversation: () =>
    queryOptions<ChiefConversationReference>({
      queryKey: ["chief", "conversation"],
      queryFn: ({ signal }) =>
        fetchJson<ChiefConversationReference>("/api/chief/conversation", { signal }),
      // A failed owner lookup is a screen state with an explicit user-controlled retry.
      // Hiding it behind automatic attempts makes a blank/new thread appear authoritative.
      retry: false
    }),
  supportedWorkerTypeManifests: () => versionedJsonQuery<WorkerTypesResponse>(["worker-types", "supported"], "/api/worker-types?supported=true"),
  workerTypeManifests: () => versionedJsonQuery<WorkerTypesResponse>(["worker-types"], "/api/worker-types"),
  /** The manifest of one Worker type, in the shape the whole list arrives in.
   *
   * A screen drawing one Ticket's stages needs one type, and the whole list is 21,544
   * bytes for fourteen of them against 1,865 for one. The answer is the same shape so
   * that nothing downstream has to know which it was handed.
   *
   * Worth knowing before moving another screen onto this: it only pays where the whole
   * list is not already being read. The Ticket page was moved onto it and then moved
   * back, because dogfooding showed the workspace shell around it already reads the list
   * to write a stage sentence on every rail row - so the single-type read added a second
   * request rather than removing the first. The review screen has no rail, reads no list,
   * and saves 91%. Check which it is before switching a screen over. */
  workerTypeRecord: (workerType: string) =>
    jsonQuery<import("./types").WorkerTypeRecord>(["worker-type-record", workerType], `/api/worker-types/${encodeURIComponent(workerType)}`),
  // The end of a turn of The Boss is an event of a conversation, and it announces no change. So a
  // message that still waits is asked about again.
  proposalMessages: (workerType: string) => ({
    ...jsonQuery<ProposalMessages>(["proposal-messages", workerType], `/api/worker-types/${encodeURIComponent(workerType)}/proposal-messages`),
    refetchInterval: (state: {state: {data?: {body: ProposalMessages}}}) =>
      state.state.data?.body.messages.some((message) => message.state === "waiting") ? PROPOSAL_MESSAGE_POLL_MS : false
  }),
  // The example stays the same while the person edits, so that the words of the card do not change under them.
  proposalExample: (workerType: string, stage: string) => queryOptions({
    queryKey: ["proposal-example", workerType, stage],
    queryFn: ({ signal }) => fetchJson<import("../../../server/proposal_editor/contracts").StageExample>(
      `/api/worker-types/${encodeURIComponent(workerType)}/stages/${encodeURIComponent(stage)}/example`, { signal }),
    staleTime: Infinity, meta: { followsChangeStream: false }
  }),
  workerTypeManifest: (workerType: string) =>
    versionedJsonQuery<WorkerTypesResponse>(
      ["worker-types", "one", workerType],
      `/api/worker-types/${encodeURIComponent(workerType)}/manifest`
    ),
  workers: () => jsonQuery<WorkersResponse>(["workers"], "/api/workers"),
  worker: (workerType: string) =>
    jsonQuery<WorkerManagementDetail>(
      ["worker", workerType],
      `/api/workers/${encodeURIComponent(workerType)}`
    ),
  skillsHome: () => jsonQuery<SkillsHomeResponse>(["skills-home"], "/api/skills"),
  notificationSettings: () =>
    jsonQuery<NotificationSettingsResponse>(
      ["notification-settings"],
      "/api/notifications/settings"
    ),
  dangerousMode: () =>
    jsonQuery<{ enabled: boolean; changed_at: number | null }>(["dangerous-mode"], "/api/dangerous-mode")
};
