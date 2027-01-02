// Generated from wire.schema.json by tools/generate_wire.ts. Do not edit.
// Required nullable fields stay required. Defaults are optional on the wire.
import wire_schema from './wire.schema.json' with { type: 'json' };
export const WIRE_SCHEMA = wire_schema;
export const PROTOCOL_VERSION = 28;
export const SPOOL_FORMAT_VERSION = 5;
export const COMMAND_JOURNAL_FORMAT_VERSION = 1;
export type AcceptanceReceipt = {
  accepted_at_vps_ms: number;
  disposition: ReceiptDisposition;
  result: JsonObject;
  sender_id: string;
  submission_id: string;
};
export type AccountLimit = { resets_at: string | null; this_model_only: boolean };
export type AgentAccountFolder = {
  account_id: string;
  outcome?: 'deleted' | 'sign_out_failed';
  program: string;
  stays_because?: string;
};
export type AgentMessageCompleted = { content: MessageContent };
export type AgentMessageDelta = { text_delta: string };
export type AgentTurnStarted = { native_timer?: boolean; reason: string };
export type AnswerApplication = { answer_id: string; applied_at_mac_ms: number; ask: AskReference };
export type AnswerPermission = {
  answer?: DurableAnswer | null;
  ask_id: string;
  kind?: 'answer_permission_ask';
  option_id: string;
};
export type AnswerUserInput = {
  answer?: DurableAnswer | null;
  answers: UserInputAnswer[];
  kind?: 'answer_user_input';
  request_id: string;
  user_input_action?: 'answer' | 'decline';
};
export type AskKind = 'permission' | 'user_input';
export type AskReference = {
  ask_id: string;
  child: ChildReference;
  kind: AskKind;
  turn: TurnToken;
};
export type BackendEvent = {
  arguments: JsonObject;
  child: ChildReference;
  method: BackendEventMethod;
  turn: TurnToken | null;
};
export type BackendEventMethod =
  | 'agent_turn_started'
  | 'agent_message_delta'
  | 'model_thinking_happened'
  | 'agent_message_completed'
  | 'command_reply_reported'
  | 'system_notice_reported'
  | 'tool_call_started'
  | 'tool_call_progress'
  | 'tool_call_finished'
  | 'plan_updated'
  | 'token_usage_reported'
  | 'context_compacted'
  | 'permission_ask_raised'
  | 'user_input_requested'
  | 'user_input_failed'
  | 'turn_ended'
  | 'vendor_session_cursor_rebound'
  | 'composer_catalog_reported'
  | 'background_task_started'
  | 'background_task_ended'
  | 'native_timers_reported'
  | 'backend_stream_ended';
export type BackendIdentity = {
  account_label?: string | null;
  detail?: string | null;
  login_command?: string | null;
  status: BackendIdentityStatus;
};
export type BackendIdentityStatus = 'authenticated' | 'unauthenticated' | 'unknown';
export type BackendInstallMethod =
  'npm_global' | 'bun_global' | 'pnpm_global' | 'homebrew' | 'native' | 'manual_only';
export type BackendModel = {
  detail?: string | null;
  display_name?: string | null;
  model_id: string;
  reasoning_effort_options?: string[] | null;
  resolved_model_id?: string | null;
  selected_variant?: string | null;
  version?: number[];
};
export type BackendPermissionAsk = {
  ask_id: string;
  detail: string | null;
  options: PermissionAskOption[];
  title: string;
  withheld_options?: PermissionAskOption[];
};
export type BackendRequest = {
  account_id?: string;
  allow_queue?: boolean;
  backend_key: string;
  operation:
    | 'capabilities'
    | 'refresh_usage'
    | 'update_backend'
    | 'install_backend'
    | 'cancel_update'
    | 'sign_in_read'
    | 'sign_in_start'
    | 'sign_in_cancel'
    | 'sign_in_return_url'
    | 'sign_out'
    | 'read_usage_summary'
    | 'github_status'
    | 'github_repositories'
    | 'github_use_for_git'
    | 'github_install_git';
  secret_id?: string;
  session_id?: string;
  update_id?: string;
  usage_summary_input?: UsageSummaryRequest;
};
export type BackendSnapshot = {
  advisory_failed?: boolean;
  advisory_pending?: boolean;
  available_models: BackendModel[];
  backend_key: ConversationBackendKey;
  default_model_id: string | null;
  default_reasoning_effort: string | null;
  diagnoses: string[];
  discard_previous?: boolean;
  executable_path: string | null;
  identity: BackendIdentity | null;
  installed: boolean;
  login_failed?: boolean;
  login_good_at?: string;
  missing_sandbox_tools?: { install_command: string | null; names: string[] };
  model_read?: 'pending' | 'levels_missing' | 'model_refused';
  models_complete?: boolean;
  models_failed?: boolean;
  models_good_at?: string;
  profile_key?: string;
  reasoning_effort_options: string[];
  update_advisory: BackendUpdateAdvisory | null;
  version: string | null;
  version_failed?: boolean;
};
export type BackendStreamEnded = object;
export type BackendUpdateAdvisory = {
  detail: string;
  install_method: BackendInstallMethod;
  latest_version: string | null;
  update_available: boolean;
  update_command: string[] | null;
};
export type BackendUserInputRequest = {
  can_decline?: boolean;
  questions: UserInputQuestion[];
  request_id: string;
};
export type BackgroundTaskEnded = { run_id?: string; task_id: string; task_status: string };
export type BackgroundTaskStarted = {
  parent_task_id?: string;
  run_id?: string;
  task_description: string;
  task_id: string;
  tool_call_id?: string;
};
export type CancelTurn = { kind?: 'cancel_running_turn' };
export type CanonicalSkillSnapshot = {
  personal_version?: string;
  required_skill_names: string[];
  sources: CanonicalSkillSource[];
};
export type CanonicalSkillSource = {
  files?: SkillFile[];
  personal?: boolean;
  shared_folder?: string;
  skill_name: string;
  source_text: string;
};
export type ChangeAccess = { asks_first: boolean; kind?: 'change_access'; mode?: string };
export type ChildCommand = {
  arguments: ChildCommandArguments;
  child: ChildReference;
  command_id: string;
  file_dependencies?: FileManifest[];
  operation: ChildOperation;
  turn: TurnToken | null;
};
export type ChildCommandArguments = (
  | StartRun
  | WritePrompt
  | Steer
  | PrepareSteerFiles
  | CancelTurn
  | AnswerPermission
  | AnswerUserInput
  | StopRun
  | RecheckCleanup
  | ChangeAccess
) & { kind: string };
export type ChildOperation =
  | 'start'
  | 'write_prompt'
  | 'steer'
  | 'prepare_steer_files'
  | 'cancel_running_turn'
  | 'answer_permission_ask'
  | 'answer_user_input'
  | 'stop'
  | 'recheck_cleanup'
  | 'change_access';
export type ChildReference = {
  child_id: string;
  conversation_id: string;
  executor_incarnation: string;
};
export type CliWrite = {
  arguments: JsonObject;
  child: ChildReference;
  operation: string;
  turn: TurnToken | null;
};
export type CommandDisposition = 'succeeded' | 'refused' | 'uncertain';
export type CommandOutcome = {
  child: ChildReference;
  command_id: string;
  disposition: CommandDisposition;
  result: JsonObject;
};
export type CommandOutcomeReply = { recorded: string[]; rejected?: RejectedCommandResult[] };
export type CommandOutcomeReport = { outcomes: CommandResult[] };
export type CommandReplyReported = { reply_text: string };
export type CommandResult = {
  backend_result?: JsonObject | null;
  child_outcome?: CommandOutcome | null;
  command_id: string;
  discovery_result?: DiscoveryResult;
  mac_sources_result?: MacSourcesResult | null;
  model_list?: JsonObject | null;
  preview_result?: PreviewResult | null;
  ticket_code_result?: TicketCodeResult | null;
  work_move_result?: WorkMoveSourceResult | null;
};
export type CommandRunCredentialRead = {
  attempt_id: string;
  field: string | null;
  name: string;
  ticket_id: string;
};
export type CommandRunCredentialValue = { value: string };
export type CommandRunEnded = {
  attempt_id: string;
  checkout_changed: boolean;
  detail: string | null;
  ended_at_ms: number;
  ending: CommandRunEnding;
  exit_status: number | null;
  log_tail: string | null;
  output: string | null;
  output_too_large: boolean;
  run_record: string;
  started_at_ms: number | null;
  ticket_id: string;
};
export type CommandRunEnding =
  'exited' | 'timed_out' | 'interrupted' | 'stopped' | 'not_started' | 'failed';
export type CommandRunIdentity = { attempt_id: string; ticket_id: string };
export type CommandRunRequest = {
  attempt_id: string;
  bring_ticket_files?: boolean;
  command_text: string;
  context: JsonObject;
  memory_enabled?: boolean;
  move_id?: string;
  move_note?: string;
  ticket_id: string;
  time_limit_seconds: number;
  workspace_repository: WorkspaceRepository | null;
};
export type CommandRunStopRequest = { attempt_id: string; ticket_id: string };
export type ComposerCatalogEntry = {
  argument_hint?: string | null;
  description: string;
  display_text: string;
  insertion_text: string;
  kind: ComposerCatalogEntryKind;
};
export type ComposerCatalogEntryKind = 'command' | 'skill' | 'app' | 'plugin';
export type ComposerCatalogReported = { composer_catalog: ComposerCatalogEntry[] };
export type ContextCompacted = object;
export type ConversationAccess = 'full';
export type ConversationBackendKey = string;
export type ConversationRoleMaterials = {
  identity_environment_variables?: [string, string][];
  role_text: string;
};
export type ConversationTurnEnding = 'completed' | 'failed' | 'interrupted';
export type DiscoveredConnection = {
  account?: string;
  borrowed?: boolean;
  host: string | null;
  id: string;
  in_a_run?: boolean;
  key_hash?: string;
  key_state: 'in_file' | 'in_env' | 'in_address' | 'elsewhere' | 'none' | 'stays';
  kind: 'remote' | 'local' | 'account_tool' | 'plugin_server';
  name: string;
  old_copy?: 'off' | 'refused' | 'tools_refused' | 'not_loaded' | 'stays';
  program: string;
  projects?: string[];
  revision: string;
};
export type DiscoveredSkill = {
  agents: string[];
  description: string;
  error?: string;
  files: string[];
  id: string;
  name: string;
  revision: string;
};
export type DiscoveryRequest = {
  copy_token?: string;
  id?: string;
  include_runtime_tools?: boolean;
  operation: 'list' | 'preview' | 'copy' | 'issues' | 'list_connections' | 'copy_connection';
  revision?: string;
  transfer_id?: string;
};
export type DiscoveryResult = {
  connections?: DiscoveredConnection[];
  error?: string;
  error_code?: string;
  files?: SkillFile[];
  header_name?: string;
  mcp_address?: string;
  shared_folder?: string;
  skills?: DiscoveredSkill[];
  text?: string;
  unreadable_programs?: string[];
  waiting_folder?: string;
  waiting_program?: string;
};
export type DurableAnswer = {
  accepted_at_vps_ms: number;
  answer_id: string;
  ask: AskReference;
  option_id: string | null;
  user_input_action?: 'answer' | 'decline';
  user_input_answers?: UserInputAnswer[] | null;
};
export type EnvelopeKind =
  'backend_event' | 'cli_write' | 'child_stopped' | 'answer_application' | 'command_run_ended';
export type ExecutorHealthRead = {
  admission_stopped: boolean;
  cleanup_uncertainties?: WorkerCleanupUncertainty[];
  identity: ExecutorIdentity | null;
  last_contact_at_ms: number | null;
  legacy_cleanup_notice?: string | null;
  oldest_item_age_ms: number | null;
  presence: PresenceClass;
  queue_depth: number | null;
  refusal: ExecutorRefusal | null;
  since_ms: number | null;
};
export type ExecutorIdentity = {
  application_revision: string;
  build_id?: string;
  connection_generation?: number;
  executor_incarnation: string;
  protocol_version: number;
  spool_format_version: number;
  supports_user_input_decline?: boolean;
  supports_work_moves?: boolean;
};
export type ExecutorRefusal = {
  peer_identity: ExecutorIdentity | null;
  reason: string;
  refused_at_ms: number;
  server_identity: ExecutorIdentity;
};
export type FileManifest = {
  byte_count: number;
  owner_id: string;
  relative_path: string;
  scope: FileScope;
  sha256: string;
};
export type FileScope = 'ticket' | 'conversation' | 'manager' | 'home';
export type FileSnapshot = { local_path: string; manifest: FileManifest };
export type FileUploadRequest = { child: ChildReference; manifest: FileManifest };
export type FurtherProof = { name: string; published_branch: string; published_revision: string };
export type FurtherRepository = {
  default_branch: string | null;
  name: string;
  published_branch?: string | null;
  published_revision?: string | null;
  repository_url: string;
};
export type HomeEntry = {
  byte_count?: number;
  kind: 'file' | 'folder' | 'link';
  mode: number;
  modified_us: number;
  relative_path: string;
  sha256?: string;
  target?: string;
};
export type HomeList = { byte_count: number; sha256: string };
export type HomeMoveAnswer = {
  folder?: string;
  list?: HomeList;
  place?: HomePlace;
  special_files?: string[];
  special_files_count?: number;
};
export type HomeMoveQuestion = {
  after_stop?: boolean;
  job_id: string;
  previous_manager_id?: string;
  step: 'place' | 'list' | 'send';
};
export type HomePlace = {
  folder: string;
  free_bytes: number;
  ignores_case: boolean;
  ignores_unicode_form: boolean;
  path_limit: number;
};
export type IpcOperation =
  'read' | 'write' | 'retry' | 'forget_answer' | 'health' | 'quiesce' | 'preview';
export type IpcRequest = {
  capability: string | null;
  child_id: string | null;
  operation: IpcOperation;
  payload: JsonObject;
  request_id: string;
  response_deadline?: number | null;
};
export type IpcResponse = {
  error: JsonObject | null;
  receipt?: ReceiptDisposition;
  request_id: string;
  result: JsonObject | null;
  unconfirmed?: UnconfirmedCliResult | null;
};
export type IpcRetryPayload = { submission_id: string };
export type IpcWritePayload = { arguments: JsonObject; keep_answer?: boolean; operation: string };
export type ItemBatch = { items: ItemSubmission[]; sender_id: string };
export type ItemBatchReply = { receipts: AcceptanceReceipt[]; stop?: ItemBatchStop | null };
export type ItemBatchStop = {
  message: string;
  missing_files?: FileManifest[];
  reason: 'retry_later' | 'missing_files';
  sequence: number;
};
export type ItemSubmission = { envelope: QueuedEnvelope; sender_refusal?: string | null };
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue =
  boolean | number | string | JsonValue[] | { [key: string]: JsonValue } | null;
export type KeptWork = {
  account_folders?: AgentAccountFolder[];
  count: number;
  erase_error?: string;
  items: KeptWorkItem[];
};
export type KeptWorkItem = { owner_id: string; path: string; reason: string };
export type LeaseRefused = {
  error: JsonObject;
  refusal: ExecutorRefusal | null;
  update: MacUpdateCheck | null;
};
export type LeaseReply = {
  accepted_at_vps_ms: number;
  agent_started_turns?: boolean;
  away_after_seconds: number;
  connections_copy?: string;
  home_sign_ins?: boolean;
  mailbox_high_sequence: number;
  native_timers?: boolean;
  server_move?: ServerMoveNotice | null;
  skill_version?: string;
  update: MacUpdateCheck;
};
export type LeaseRequest = {
  account_switch?: boolean;
  admission_stopped: boolean;
  agent_access?: boolean;
  agent_accounts?: boolean;
  backend_controls?: boolean;
  backend_installs?: boolean;
  brings_homes?: boolean;
  brings_ticket_files?: boolean;
  can_sleep?: boolean;
  cleanup_uncertainties?: WorkerCleanupUncertainty[];
  cloud_accounts?: boolean;
  command_runs?: boolean;
  driver_kinds?: ConversationBackendKey[];
  found_connections?: boolean;
  github?: boolean;
  github_relay?: boolean;
  going_to_sleep?: boolean;
  holds_old_server?: boolean;
  identity: ExecutorIdentity;
  installed_skills?: string;
  legacy_cleanup_notice?: string | null;
  mac_sources?: boolean;
  mac_wall_clock_ms: number;
  manager_workspace_handoff?: boolean;
  messages?: boolean;
  oldest_item_age_ms: number | null;
  personal_skills?: boolean;
  prepare_steer_files?: boolean;
  process_id: number;
  queue_depth: number;
  recorded_usage?: boolean;
  removes_itself?: boolean;
  simulator_public_key?: string;
  skill_issues?: boolean;
  staff_command?: boolean;
  starts_reviewers?: boolean;
  starts_subagents?: boolean;
  ticket_code?: boolean;
  ticket_previews?: boolean;
  waiting_conversations: WaitingConversation[];
  waiting_conversations_truncated: boolean;
  working_turns: WorkingTurn[];
  writes_starting_files?: boolean;
};
export type LiveEventBatch = { events: BackendEvent[] };
export type LiveReadRequest = { child: ChildReference; params: JsonObject; path: string };
export type MacLocalStatus = {
  admission_stopped: boolean;
  going_to_sleep: boolean;
  identity: ExecutorIdentity;
  last_lease_failure: string | null;
  lease_accepted_at_mac_ms: number | null;
  outbox_delivery?: JsonObject;
  process_id: number;
  refusal: ExecutorRefusal | null;
};
export type MacRuntimeManifest = {
  application_revision: string;
  architecture: string;
  build_id?: string;
  platform: string;
  schema_version: number;
};
export type MacRuntimeSelection = {
  application_revision: string;
  archive_sha256: string;
  connection_generation: number;
  executor_incarnation: string;
  previous_revision: string;
  previous_runtime_path: string | null;
  request_id: string;
  runtime_path: string;
};
export type MacSourcesRequest = {
  channel: string | null;
  contacts: boolean;
  imessage: boolean;
  key_sha256: string;
  messages?: boolean;
  show: ('imessage' | 'contacts') | null;
};
export type MacSourcesResult = { error: string | null };
export type MacUpdateAuthorization = {
  application_revision: string;
  archive_sha256: string;
  identity: ExecutorIdentity;
  request_id: string;
};
export type MacUpdateCheck = {
  prefetch?: MacUpdatePrefetch | null;
  schema_version: number;
  target: MacUpdateTarget | null;
  trial_authorization?: boolean;
};
export type MacUpdatePhase =
  'waiting' | 'downloading' | 'ready_to_restart' | 'current' | 'failed' | 'reverted';
export type MacUpdatePrefetch = {
  application_revision: string;
  archive_path: string;
  archive_sha256: string;
  archive_size: number;
  build_id?: string;
};
export type MacUpdateReport = {
  application_revision: string;
  detail?: string | null;
  identity?: ExecutorIdentity | null;
  phase: MacUpdatePhase;
  request_id: string;
  trial_authorization?: boolean;
};
export type MacUpdateStatus = {
  detail?: string | null;
  phase: MacUpdatePhase | 'unavailable';
  request_id: string;
  target_revision: string;
};
export type MacUpdateTarget = {
  activate: boolean;
  application_revision: string;
  archive_path: string;
  archive_sha256: string;
  archive_size: number;
  build_id?: string;
  mode: UpdateMode;
  request_id: string;
};
export type MailboxCommand = {
  backend_request?: BackendRequest | null;
  child_command?: ChildCommand | null;
  command_id: string;
  command_run_request?: CommandRunRequest | null;
  command_run_stop_request?: CommandRunStopRequest | null;
  command_sequence: number;
  created_at_vps_ms: number;
  discovery_request?: DiscoveryRequest;
  mac_sources_request?: MacSourcesRequest | null;
  model_list_request?: ModelListRequest | null;
  preview_request?: PreviewRequest | null;
  ticket_code_request?: TicketCodeRequest | null;
  work_move_request?: WorkMoveSourceRequest | null;
};
export type MailboxPollReply = { commands: MailboxCommand[]; warm_repository?: string };
export type MessageContent = MessagePiece[];
export type MessageFile = {
  byte_count: number;
  file_name: string;
  media_type: string;
  stored_file_id: string;
};
export type MessageImage = {
  file_name?: string | null;
  media_type: string;
  stored_file_id: string;
};
export type MessagePiece = MessageText | MessageImage | MessageFile;
export type MessageText = { text: string };
export type ModelListRequest = { account_id?: string; backend_key: string; refresh: boolean };
export type ModelThinkingHappened = object;
export type NativeTimersReported = { timers_can_fire: boolean };
export type OldCopyAccount = { copied_from: string[]; service: string };
export type OldCopyAccounts = { accounts: OldCopyAccount[]; machine_id: string };
export type PermissionAskOption = { label: string; option_id: string; option_kind: string };
export type PermissionAskRaised = { ask: BackendPermissionAsk };
export type PlanEntry = { status: PlanEntryStatus; text: string };
export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed';
export type PlanUpdated = { entries: PlanEntry[] };
export type PrepareSteerFiles = { kind: 'prepare_steer_files'; stored_file_ids: string[] };
export type PresenceClass = 'present' | 'asleep' | 'not_heard_from' | 'never' | 'refused';
export type PreviewRequest = { generation: string; port: number; ticket_id: string };
export type PreviewResult = { error: string | null };
export type PromptDeliveryMode = 'queue' | 'send_now' | 'steer';
export type QueuedEnvelope = {
  conversation_id: string;
  file_dependencies?: FileManifest[];
  kind: EnvelopeKind;
  payload: JsonObject;
  sender_id: string;
  sequence: number;
  submission_id: string;
};
export type QuiesceRequest = { exit_when_ready: boolean };
export type Quiescence = {
  active_turn_count: number;
  admission_stopped: boolean;
  idle_children_stopped: boolean;
  pending_callback_count: number;
  uncertain_operation_count: number;
  unsent_entry_count: number;
};
export type QuiescenceReceipt = {
  exit_committed: boolean;
  identity: ExecutorIdentity;
  process_id: number;
  quiescence: Quiescence;
};
export type ReceiptDisposition = 'accepted' | 'refused' | 'uncertain';
export type RecheckCleanup = {
  kind?: 'recheck_cleanup';
  source: ChildReference;
  ticket_id: string;
};
export type RejectedCommandResult = { command_id: string; reason: string };
export type ResolvedConversationStart = {
  access: ConversationAccess;
  account_id?: string;
  asks_first?: boolean;
  backend_key: ConversationBackendKey;
  conversation_id: string;
  dangerous_mode?: boolean;
  mode?: string;
  model: string;
  previous_account_id?: string;
  reasoning_effort: string | null;
  role_materials: ConversationRoleMaterials | null;
  workspace_folder: string;
  workspace_path_policy?: WorkspacePathPolicy;
};
export type ServerLocation = {
  move_number: number;
  server_id: string;
  server_url: string | null;
  state: 'active' | 'moved';
};
export type ServerMoveNotice = { move_id: string };
export type ServiceCall = {
  body: JsonObject | null;
  child: ChildReference | null;
  command_run: CommandRunIdentity | null;
  path: string;
};
export type SkillFile = { content: string; executable: boolean; path: string };
export type StartRun = {
  bring_ticket_files?: boolean;
  canonical_skill_snapshot: CanonicalSkillSnapshot;
  home_list?: HomeList;
  kind?: 'start';
  manager_frame?: string;
  memory_enabled?: boolean;
  move_id?: string;
  move_note?: string;
  old_copies?: OldCopyAccounts;
  previous_manager_id?: string;
  resolved_start: ResolvedConversationStart;
  starting_home?: StartingHome;
  supervision_protocol?: number;
  vendor_session_cursor?: string | null;
  workspace_home_relative?: string | null;
  workspace_repository?: WorkspaceRepository | null;
};
export type StartingFile = { path: string; text: string };
export type StartingHome = { files: StartingFile[]; instructions: string };
export type Steer = {
  content: MessageContent;
  kind?: 'steer';
  prepared_files_command_id?: string;
  sender_content?: MessageContent | null;
  sender_label: string;
};
export type StopRun = { ends_work?: boolean; kind?: 'stop' };
export type SystemNoticeReported = { notice_text: string };
export type TicketCheckout = { name: string; unpushed_files: number };
export type TicketCodeRequest = {
  notice?: string;
  operation: 'prepare' | 'read';
  repository: WorkspaceRepository;
  ticket_id: string;
};
export type TicketCodeResult = {
  checkouts: TicketCheckout[];
  error: string | null;
  pull_requests: TicketPullRequest[] | null;
};
export type TicketFileListLine = { file?: FileManifest; unsent?: UnsentTicketFile };
export type TicketPullRequest = {
  additions: number;
  base_branch: string;
  deletions: number;
  head_repository: string | null;
  number: number;
  repository: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  title: string;
  url: string;
};
export type TokenUsageReported = {
  cached_input_tokens?: number | null;
  cost_usd?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
};
export type ToolCallFinished = {
  detail?: string | null;
  tool_call_id: string;
  tool_call_status: ToolCallStatus;
};
export type ToolCallProgress = { detail: string; tool_call_id: string };
export type ToolCallStarted = {
  detail?: string | null;
  title: string;
  tool_call_id: string;
  tool_kind: string;
};
export type ToolCallStatus = 'completed' | 'failed';
export type TurnEnded = {
  account_history_refused?: boolean;
  account_limit?: AccountLimit | null;
  ending: ConversationTurnEnding;
  error_summary?: string | null;
  model_not_found?: boolean;
  sign_in_needed?: boolean;
  standard_error_tail?: string | null;
};
export type TurnToken = { conversation_id: string; turn_number: number };
export type UnconfirmedCliResult = {
  acceptance?: 'unconfirmed';
  publication: 'unknown' | 'preparing' | 'queued';
  request_id: string;
  submission_id: string;
};
export type UnsentTicketFile = {
  reason: 'unreadable' | 'not_a_file' | 'name';
  relative_path: string;
};
export type UpdateMode = 'now' | 'idle';
export type UsageSummaryRequest = {
  resolution?: 'day' | 'hour';
  sinceDay: string;
  sinceTime?: string;
  timeZone: string;
  untilDay: string;
  untilTime?: string;
};
export type UserInputAnswer = {
  answers: string[];
  attachments?: (MessageImage | MessageFile)[];
  question_id: string;
};
export type UserInputFailed = { detail: string; request_id: string };
export type UserInputOption = { description: string; label: string };
export type UserInputQuestion = {
  allow_other: boolean;
  header: string;
  multi_select: boolean;
  options: UserInputOption[];
  question: string;
  question_id: string;
  text_only?: boolean;
};
export type UserInputRequested = { request: BackendUserInputRequest };
export type VendorSessionCursorRebound = { vendor_session_cursor: string };
export type WaitingConversation = { conversation_id: string; oldest_sequence: number };
export type WorkMoveProof = {
  further?: FurtherProof[];
  published_branch: string | null;
  published_revision: string | null;
};
export type WorkMoveSourceRequest = {
  files_only?: boolean;
  home?: HomeMoveQuestion;
  owner_id: string;
  owner_kind: 'ticket' | 'manager' | 'chief' | 'machine';
  repository?: WorkspaceRepository;
};
export type WorkMoveSourceResult = {
  checkout_note?: string;
  error: string | null;
  files_refused?: string[];
  files_refused_count?: number;
  files_sending?: boolean;
  home?: HomeMoveAnswer;
  kept_work?: KeptWork;
  proof: WorkMoveProof | null;
};
export type WorkerCleanupUncertainty = {
  conversation_id: string;
  reason: string;
  ticket_id: string;
};
export type WorkerSetupReport = {
  child: ChildReference;
  step: 'preparing_workspace' | 'waiting_for_skills' | 'waiting_for_program' | 'starting_worker';
};
export type WorkingTurn = { child: ChildReference; tool_running: boolean; turn: TurnToken };
export type WorkspaceIdentity = { machine_id: string; workspace_id: string };
export type WorkspacePathPolicy = 'home_relative' | 'absolute' | 'executor_default';
export type WorkspaceRegistrationRequest = { child: ChildReference; workspace: WorkspaceIdentity };
export type WorkspaceRepository = {
  default_branch: string | null;
  further?: FurtherRepository[];
  name?: string;
  published_branch?: string | null;
  published_revision?: string | null;
  repository_url: string | null;
  starting_branch?: string | null;
};
export type WorkspaceRetirementReply = { authorized: boolean };
export type WorkspaceRetirementRequest = {
  replay?: boolean;
  state: WorkspaceState;
  workspace: WorkspaceIdentity;
};
export type WorkspaceState = {
  deleted: boolean;
  ended_at: number | null;
  is_backlogged?: boolean;
  ticket_id: string;
};
export type WorkspaceStatesReply = {
  at_vps_ms: number;
  deleted_manager_ids?: string[];
  removed_accounts?: AgentAccountFolder[];
  simulator_public_key?: string;
  states: WorkspaceState[];
};
export type WorkspaceStatesRequest = {
  account_folders?: AgentAccountFolder[];
  manager_ids?: string[];
  simulator_issuer?: string;
  ticket_ids: string[];
};
export type WritePrompt = {
  automatic_compaction?: boolean;
  content: MessageContent;
  kind?: 'write_prompt';
  mode: PromptDeliveryMode;
  model_change?: string | null;
  reasoning_effort_change?: string | null;
  reasoning_effort_is_set?: boolean;
  sender_content: MessageContent;
  sender_label: string;
  sender_message_count?: number;
};
export interface WireTypes {
  AgentTurnStarted: AgentTurnStarted;
  AcceptanceReceipt: AcceptanceReceipt;
  AgentMessageCompleted: AgentMessageCompleted;
  AgentMessageDelta: AgentMessageDelta;
  AnswerApplication: AnswerApplication;
  AnswerPermission: AnswerPermission;
  AnswerUserInput: AnswerUserInput;
  AskReference: AskReference;
  BackendEvent: BackendEvent;
  BackendSnapshot: BackendSnapshot;
  BackendStreamEnded: BackendStreamEnded;
  BackgroundTaskEnded: BackgroundTaskEnded;
  BackgroundTaskStarted: BackgroundTaskStarted;
  NativeTimersReported: NativeTimersReported;
  CancelTurn: CancelTurn;
  CanonicalSkillSnapshot: CanonicalSkillSnapshot;
  CanonicalSkillSource: CanonicalSkillSource;
  ChildCommand: ChildCommand;
  ChildReference: ChildReference;
  CliWrite: CliWrite;
  CommandOutcome: CommandOutcome;
  CommandOutcomeReply: CommandOutcomeReply;
  CommandOutcomeReport: CommandOutcomeReport;
  CommandReplyReported: CommandReplyReported;
  SystemNoticeReported: SystemNoticeReported;
  CommandResult: CommandResult;
  ComposerCatalogReported: ComposerCatalogReported;
  ContextCompacted: ContextCompacted;
  DurableAnswer: DurableAnswer;
  ExecutorHealthRead: ExecutorHealthRead;
  ExecutorIdentity: ExecutorIdentity;
  ExecutorRefusal: ExecutorRefusal;
  FileManifest: FileManifest;
  FileSnapshot: FileSnapshot;
  FileUploadRequest: FileUploadRequest;
  IpcRequest: IpcRequest;
  IpcResponse: IpcResponse;
  IpcRetryPayload: IpcRetryPayload;
  IpcWritePayload: IpcWritePayload;
  ItemBatch: ItemBatch;
  ItemBatchReply: ItemBatchReply;
  ItemBatchStop: ItemBatchStop;
  ItemSubmission: ItemSubmission;
  JsonObject: JsonObject;
  KeptWork: KeptWork;
  LeaseRefused: LeaseRefused;
  LeaseReply: LeaseReply;
  LeaseRequest: LeaseRequest;
  LiveEventBatch: LiveEventBatch;
  LiveReadRequest: LiveReadRequest;
  ServiceCall: ServiceCall;
  MacLocalStatus: MacLocalStatus;
  MacRuntimeManifest: MacRuntimeManifest;
  MacRuntimeSelection: MacRuntimeSelection;
  MacUpdateAuthorization: MacUpdateAuthorization;
  MacUpdateCheck: MacUpdateCheck;
  MacUpdatePrefetch: MacUpdatePrefetch;
  MacUpdateReport: MacUpdateReport;
  MacUpdateStatus: MacUpdateStatus;
  MacUpdateTarget: MacUpdateTarget;
  MailboxCommand: MailboxCommand;
  MailboxPollReply: MailboxPollReply;
  ModelListRequest: ModelListRequest;
  ModelThinkingHappened: ModelThinkingHappened;
  PermissionAskRaised: PermissionAskRaised;
  PlanUpdated: PlanUpdated;
  QueuedEnvelope: QueuedEnvelope;
  QuiesceRequest: QuiesceRequest;
  Quiescence: Quiescence;
  QuiescenceReceipt: QuiescenceReceipt;
  RecheckCleanup: RecheckCleanup;
  RejectedCommandResult: RejectedCommandResult;
  ResolvedConversationStart: ResolvedConversationStart;
  StartRun: StartRun;
  Steer: Steer;
  StopRun: StopRun;
  TokenUsageReported: TokenUsageReported;
  ToolCallFinished: ToolCallFinished;
  ToolCallProgress: ToolCallProgress;
  ToolCallStarted: ToolCallStarted;
  TurnEnded: TurnEnded;
  TurnToken: TurnToken;
  UnconfirmedCliResult: UnconfirmedCliResult;
  UserInputAnswer: UserInputAnswer;
  UserInputFailed: UserInputFailed;
  UserInputRequested: UserInputRequested;
  VendorSessionCursorRebound: VendorSessionCursorRebound;
  WaitingConversation: WaitingConversation;
  WorkerCleanupUncertainty: WorkerCleanupUncertainty;
  WorkerSetupReport: WorkerSetupReport;
  WorkingTurn: WorkingTurn;
  WorkspaceIdentity: WorkspaceIdentity;
  WorkspaceRegistrationRequest: WorkspaceRegistrationRequest;
  WorkspaceRepository: WorkspaceRepository;
  WorkspaceRetirementReply: WorkspaceRetirementReply;
  WorkspaceRetirementRequest: WorkspaceRetirementRequest;
  WorkspaceState: WorkspaceState;
  WorkspaceStatesReply: WorkspaceStatesReply;
  WorkspaceStatesRequest: WorkspaceStatesRequest;
  WritePrompt: WritePrompt;
  ServerLocation: ServerLocation;
  BackendRequest: BackendRequest;
  MacSourcesRequest: MacSourcesRequest;
  MacSourcesResult: MacSourcesResult;
  WorkMoveSourceRequest: WorkMoveSourceRequest;
  WorkMoveProof: WorkMoveProof;
  WorkMoveSourceResult: WorkMoveSourceResult;
  PreviewRequest: PreviewRequest;
  PreviewResult: PreviewResult;
  CommandRunEnded: CommandRunEnded;
  CommandRunRequest: CommandRunRequest;
  CommandRunStopRequest: CommandRunStopRequest;
  CommandRunCredentialRead: CommandRunCredentialRead;
  CommandRunCredentialValue: CommandRunCredentialValue;
  TicketFileListLine: TicketFileListLine;
  HomeEntry: HomeEntry;
  TicketCodeRequest: TicketCodeRequest;
  TicketCodeResult: TicketCodeResult;
}
export type WireRootName = keyof WireTypes;
