import type { ExecutorHealth, TicketLocale } from "./ticketMachines";
import { MACHINE_HEALTH_POLL_MS, MACHINE_REMOVAL_POLL_MS, SERVER_MOVE_POLL_MS, WORK_MOVE_POLL_MS } from "./machines/config";
import { serverMoveActive } from "./machines/logic/serverMove";
import { machineUpdateInProgress } from "./machines/machineUpdateStatus";
import { queryOptions } from "@tanstack/svelte-query";
import { fetchJson, PlannerFetchError } from "./api";
import { resourceQuery, type ResourceQueryData } from "./resourceVersions/query";
import type { ConversationStartValues, OwnerMessage } from "./conversation/wire";
import { backendQuery } from "./conversation/backendQuery";
import { recordedUsagePath, type RecordedUsage, type RecordedUsageRead, type UsageSummaryInput } from "./conversation/recordedUsageWire";
import type { CloudAccount, ConnectionAccount, ConnectionTool } from "../../../server/shared/connections";
import { readBossInSlack } from "./connections/bossInSlack";
import { readBossInTelegram } from "./connections/bossInTelegram";
import { readSavedKeys } from "./connections/savedKeys";
import { readServiceCatalog } from "./connections/catalog";
import { readDrivers } from "./drivers/read";
import type { DriversResponse } from "./drivers/contracts";
import type { WorkspaceTicket } from "./ticketWorkspace/contracts";
import type { WorkerTypesResponse } from "./lifecycle";
import type { ReviewQueueResponse } from "../../../server/navigation/views/review_queue_contracts";
import type {
  ChiefPageSettings,
  EmployeeConfigurationSnapshot,
  NotificationSettingsResponse,
  ProjectsResponse,
  SkillsHomeResponse,
  ManagersResponse,
  ManagerWorkspace,
  ManagerWorkspaceContent,
  WorkerManagementDetail,
  WorkersResponse
} from "./types";

const FIRST_TASK_POLL_MS = 2_000;
const BOSS_CODE_POLL_MS = 1_500;
const BOSS_LINE_POLL_MS = 15_000;
const MAC_FOLDERS_POLL_MS = 3_000;
const PROPOSAL_MESSAGE_POLL_MS = 5_000;
const WRAPPED_POLL_MS = 2_000;
const WRAPPED_SIGN_IN_POLL_MS = 30_000;
const HOUR_MS = 3_600_000;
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
  // Polled, because the machine can answer again while the person reads the confirm.
  machineRemoval: (machineId: string) => ({
    ...jsonQuery<{ machine: import("../../../server/machines/contracts").MachineRemovalView | null }>(
      ["machine-removal", machineId], `/api/machines/${encodeURIComponent(machineId)}/removal`),
    retry: false, refetchInterval: MACHINE_REMOVAL_POLL_MS}),
  // The person allows a folder on the Mac, and its line must change by itself.
  macFolders: (machineId: string) => ({
    ...jsonQuery<{ folders: import("../../../server/shared/connections").MacFolder[] }>(
      ["mac-folders", machineId], `/api/connections/mac-folders/${encodeURIComponent(machineId)}`),
    retry: false,
    refetchInterval: ({state}: {state: {data?: {body: {folders: import("../../../server/shared/connections").MacFolder[]}}}}) =>
      state.data?.body.folders.some(folder => !folder.allowed) ? MAC_FOLDERS_POLL_MS : false as const}),
  schedules: () => jsonQuery<import("../../../server/schedules/contracts").ScheduleGroup[]>(["schedules"], "/api/schedules"),
  watches: () => jsonQuery<import("../../../server/watches/contracts").WatchList>(["watches"], "/api/watches"),
  // Only a new month or a running page changes it, so it does not follow the change stream.
  wrapped: (shelf = false) => ({
    ...jsonQuery<import("../../../server/wrapped/contracts").WrappedView>(["wrapped", shelf ? "shelf" : "card"],
      `/api/wrapped?zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}${shelf ? "&shelf=true" : ""}`),
    meta: { resourceBody: true, followsChangeStream: false }, refetchOnWindowFocus: true, retry: false,
    refetchInterval: ({state}: {state: {status: string; data?: {body: import("../../../server/wrapped/contracts").WrappedView}}}) =>
      { const view = state.data?.body; return view?.running || (state.status !== "error" && view?.months.some(({counting}) => counting)) || view?.missing?.looking ? WRAPPED_POLL_MS : view?.missing ? WRAPPED_SIGN_IN_POLL_MS : HOUR_MS; }
  }),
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
  agentAccounts: () => ({...jsonQuery<import("./agentAccounts").AgentAccounts>(["agent-accounts"], "/api/agent-accounts"), retry: false}),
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
  memory: () => ({...jsonQuery<import("./memory/memory").MemoryView>(["memory"], "/api/memory"), retry: false}),
  claims: () => ({...jsonQuery<import("./memory/memory").ClaimsView>(["claims"], "/api/memory/claims"), retry: false}),
  lessonsNotUsed: () => jsonQuery<{ lessons: readonly import("../../../server/memory/contracts").LessonNotUsed[] }>(["memory", "not-used"], "/api/memory/learning/not-used"),
  workingText: () => jsonQuery<import("../../../server/memory/contracts").WorkingText>(["memory", "working-text"], "/api/memory/working-text"),
  memorySources: () => jsonQuery<import("../../../server/memory_sources/contracts").MemorySourcesView>(["memory-sources"], "/api/memory/sources"),
  memoryTokens: () => ({...jsonQuery<import("./memory/memory").MemoryTokensView>(["memory-tokens"], "/api/memory/tokens"), retry: false}),
  projects: () => versionedJsonQuery<ProjectsResponse>(["projects"], "/api/projects?detail=full"),
  avatars: () => versionedJsonQuery<import("../../../server/managers/contracts").AvatarsResponse>(["avatars"], "/api/avatars"),
  reviewQueue: () => ({
    ...versionedJsonQuery<ReviewQueueResponse>(["review-queue"], "/api/review/queue"),
    select: ({ body, readStartedAt }: ResourceQueryData<ReviewQueueResponse>) => ({ ...body, readStartedAt })
  }),
  reviewFinalPage: () =>
    versionedJsonQuery<{ page: import("../../../server/shared/reviewFinalPage.ts").ReviewFinalPage | null }>(["review-final-page"], "/api/managers/chief/review-page"),
  /** The messages that Review still shows from this one on. None are left after a reply on any device,
   *  or when their owner takes no more messages. */
  unansweredMessages: (conversationId: string, fromSequence: number) => ({
    ...jsonQuery<{ messages: OwnerMessage[] }>(["unanswered-messages", conversationId, fromSequence],
      `/api/review/unanswered-messages/${encodeURIComponent(conversationId)}?from=${fromSequence}`),
    gcTime: 0,
    select: ({ body }: ResourceQueryData<{ messages: OwnerMessage[] }>) => ({ ...body, conversationId })
  }),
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
  // The one entry for a Ticket. It names the long text that it holds, so a change of anything
  // else sends no text.
  workspaceTicket: (ticketId: string) =>
    resourceQuery<WorkspaceTicket>(["ticket", ticketId, "workspace"], `/api/tickets/${encodeURIComponent(ticketId)}/workspace`, true, {
      name: (body) => "text_sha256" in body ? body.text_sha256 : undefined,
      restore: (body, held) => "text_unchanged" in body && "text_sha256" in body && "text_sha256" in held
        ? { ...body, field_values: held.field_values,
          pending_proposal: body.pending_proposal && held.pending_proposal
            && { ...body.pending_proposal, body: held.pending_proposal.body, card: held.pending_proposal.card } } : body
    }),
  // Outside the change stream: a read asks the machine, which is itself a change on the server.
  // The Ticket page reads it again when the Ticket changes.
  ticketCode: (ticketId: string) => ({
    ...jsonQuery<import("../../../server/shared/ticketCode.ts").TicketCode>(["ticket", ticketId, "code"], `/api/tickets/${encodeURIComponent(ticketId)}/code`),
    meta: { resourceBody: true, followsChangeStream: false }, refetchOnWindowFocus: true, retry: false
  }),
  workspaceTicketField: (ticketId: string, field: string) =>
    versionedJsonQuery<import("./ticketWorkspace/contracts").WorkspaceFieldBody>(["ticket", ticketId, "workspace", "field", field], `/api/tickets/${encodeURIComponent(ticketId)}/workspace/fields/${encodeURIComponent(field)}`),
  // The proposal that a line in a chat opens.
  filedProposal: (ticketId: string, conversationId: string, sequence: number) =>
    jsonQuery<import("../../../server/shared/ticketWorkspace").FiledProposalBody>(["ticket", ticketId, "filed-proposal", conversationId, sequence],
      `/api/tickets/${encodeURIComponent(ticketId)}/workspace/filed-proposals/${encodeURIComponent(conversationId)}/${sequence}`),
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
      ["chief", "settings"], "/api/managers/chief/settings"
    ),
  chiefConversationStartValues: () =>
    versionedJsonQuery<ConversationStartValues>(
      ["chief", "conversation-start-values"],
      "/api/managers/chief/conversation/start-values"
    ),
  chiefConversation: () =>
    queryOptions<ChiefConversationReference>({
      queryKey: ["chief", "conversation"],
      queryFn: ({ signal }) =>
        fetchJson<ChiefConversationReference>("/api/managers/chief/conversation", { signal }),
      // A failed owner lookup is a screen state with an explicit user-controlled retry.
      // Hiding it behind automatic attempts makes a blank/new thread appear authoritative.
      retry: false
    }),
  supportedWorkerTypeManifests: () => versionedJsonQuery<WorkerTypesResponse>(["worker-types", "supported"], "/api/worker-types?supported=true"),
  workerTypeRecord: (workerType: string) =>
    jsonQuery<import("./types").WorkerTypeRecord>(["worker-type-record", workerType], `/api/worker-types/${encodeURIComponent(workerType)}`),
  workerTypeLearning: (workerType: string) =>
    jsonQuery<import("../../../server/shared/workflow").WorkerTypeLearning>(["worker-type-learning", workerType], `/api/worker-types/${encodeURIComponent(workerType)}/learning`),
  // The list of other people comes from the internet, so it does not follow each change here.
  packages: () => ({
    ...jsonQuery<import("../../../server/packages/contracts").PackageListResponse>(["packages", "list"], "/api/packages"),
    meta: { resourceBody: true, followsChangeStream: false }, refetchOnMount: "always" as const, retry: false
  }),
  package: (id: string) => ({
    ...jsonQuery<import("../../../server/packages/contracts").PackageResponse>(["packages", "one", id], `/api/packages/${encodeURIComponent(id)}`),
    meta: { resourceBody: true, followsChangeStream: false }, refetchOnMount: "always" as const, retry: false
  }),
  managerPackage: (managerId: string) =>
    versionedJsonQuery<import("../../../server/packages/contracts").ManagerPackageResponse>(["manager", managerId, "package"], `/api/managers/${encodeURIComponent(managerId)}/package`),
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
  /** Only a new home answers with a step. An older home has no such address, and so no setup. */
  homeSetup: () => queryOptions({
    queryKey: ["home-setup"], queryFn: () => fetchJson<import("../../../server/home_setup/contracts").HomeSetup>("/api/home-setup"),
    staleTime: Infinity, retry: false, meta: { followsChangeStream: false }
  }),
  firstTask: () => queryOptions({
    queryKey: ["first-task"], queryFn: () => fetchJson<{ first_task: import("../../../server/home_setup/contracts").FirstTask | null }>("/api/home-setup/first-task"),
    refetchInterval: query => query.state.data?.first_task ? FIRST_TASK_POLL_MS : false,
    retry: false, meta: { followsChangeStream: false }
  }),
  connections: () => jsonQuery<{ accounts: ConnectionAccount[]; cloud_accounts: CloudAccount[] }>(["connections"], "/api/connections"),
  /** `on` is the switch of the whole home. A computer that exists stays in the list while it is off. */
  cloudComputers: () => jsonQuery<{ on: boolean; computers: import("../../../server/shared/cloud").CloudComputerRow[] }>(["cloud-computers"], "/api/cloud-computers"),
  agentSignIns: () => jsonQuery<{ sign_ins: import("./cloud/setupSteps").AgentSignIn[] }>(["agent-sign-ins"], "/api/agent-sign-ins"),
  /** The setup card of the chat that waits for this task. Null when no agent asked for it. */
  cloudSetupCard: (ticketId: string) => jsonQuery<{ card: import("../../../server/shared/conversationView").ConnectionCardRowBody | null }>(["cloud-setup-card", ticketId], `/api/cloud-setup/tickets/${encodeURIComponent(ticketId)}`),
  commandApprovalCard: (ticketId: string) => jsonQuery<{ card: import("../../../server/shared/conversationView").ConnectionCardRowBody | null }>(["command-approval-card", ticketId], `/api/command-approvals/tickets/${encodeURIComponent(ticketId)}`),
  savedKeys: () => queryOptions({ queryKey: ["saved-keys"], queryFn: readSavedKeys, retry: false }),
  connectionCatalog: () => queryOptions({
    queryKey: ["connection-catalog"], queryFn: readServiceCatalog, staleTime: Infinity, retry: false, meta: { followsChangeStream: false }
  }),
  /** Read again when the account changes. Each read asks the connector, so it does not follow every other change. */
  connectionTools: (account: Pick<ConnectionAccount, "account_id" | "updated_at">) => queryOptions({
    queryKey: ["connection-tools", account.account_id, account.updated_at],
    queryFn: () => fetchJson<{ tools: ConnectionTool[] }>(`/api/connections/accounts/${account.account_id}/tools`),
    placeholderData: (previous, query) => query?.queryKey[1] === account.account_id ? previous : undefined,
    retry: false, meta: { followsChangeStream: false }
  }),
  // The home holds the code and the line in memory, so no change signal tells of them.
  bossInSlack: () => queryOptions({
    queryKey: ["boss-in-slack"], queryFn: readBossInSlack,
    refetchInterval: query => query.state.data?.state === "waiting_for_code" ? BOSS_CODE_POLL_MS : BOSS_LINE_POLL_MS
  }),
  bossInTelegram: () => queryOptions({
    queryKey: ["boss-in-telegram"], queryFn: readBossInTelegram,
    refetchInterval: query => query.state.data?.state === "waiting_for_code" ? BOSS_CODE_POLL_MS : BOSS_LINE_POLL_MS
  }),
  connectionDangerousMode: () =>
    jsonQuery<{ enabled: boolean; changed_at: number | null }>(["connection-dangerous-mode"], "/api/connections/dangerous-mode"),
  dangerousMode: () =>
    jsonQuery<{ enabled: boolean; changed_at: number | null }>(["dangerous-mode"], "/api/dangerous-mode"),
  agentAccess: () =>
    jsonQuery<import("../../../server/agent_access/contracts").AgentAccessResponse>(["agent-access"], "/api/agent-access"),
  // Each start asks again, because the answer can change while the app is closed.
  agentAsksFirst: () => ({
    ...jsonQuery<{ asks_first: boolean; version: string }>(["agent-asks-first"], "/api/agent-access/asks-first"),
    meta: { resourceBody: true, savedForNextLaunch: false }
  })
};
