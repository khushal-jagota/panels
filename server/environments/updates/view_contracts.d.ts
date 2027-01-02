import type {
  ClientCompatibility,
  ClientIdentity,
} from '../../client_versions/view_contracts.d.ts';
export type UpdateState =
  'not_checked' | 'check_unavailable' | 'up_to_date' | 'available' | 'updating' | 'failed';
export type UpdateAction = 'update' | 'retry';

export type UpdateAttemptState = 'preparing' | 'installing' | 'done' | 'failed';

export interface MachineUpdateState {
  attempt_id: string | null;
  machine_id: string;
  name: string;
  platform: string;
  present: boolean;
  build_id: string | null;
  target_build_id: string | null;
  changed: boolean;
  state: 'current' | 'available' | 'waiting' | 'updating' | 'failed' | 'unavailable';
  request_id: string | null;
  detail: string | null;
  can_retry: boolean;
}
export interface UpdateInterruption {
  stops_agents: boolean;
  agents: readonly string[];
  machine_ids: readonly string[];
}
export type ServerUpdateStep = 'backup' | 'starting' | 'pausing' | 'restarting';
export interface UpdateAttemptView {
  attempt_id: string;
  from_sha: string;
  to_sha: string;
  state: UpdateAttemptState;
  completed_at?: string | null;
  detail: string | null;
  deadline_at: string | null;
  started_at?: string;
  step?: ServerUpdateStep | null;
  interruption: UpdateInterruption | null;
  rollback_failed?: boolean;
  /**
   * Older servers omit this field, and a Mac app acts only on an attempt that carries a
   * confirmation.
   */
  confirmation?: UpdateConfirmation | null;
}
export interface UpdateConfirmation {
  client: Pick<ClientIdentity, 'kind' | 'device_id' | 'version'> | null;
  mac: boolean;
  expires_at: string;
  machines: readonly Pick<MachineUpdateState, 'machine_id' | 'target_build_id'>[];
  minimum_bridge_version: number | null;
}

export interface UpdateCardMachine extends MachineUpdateState {
  label: string;
}
export interface UpdateCardView {
  title: string;
  tone: 'changing' | 'settled' | 'wrong' | 'done';
  detail: string | null;
  action: { label: string; does: 'install' | 'retry' } | null;
  track: boolean;
  impact: { sentence: string; agents: readonly string[] } | null;
  warnings: readonly string[];
  machines: readonly UpdateCardMachine[];
  experience?: UpdateCardExperience;
}
export interface UpdateCardExperience {
  copy: {
    confirm: { title: string; lead: string; interruption: string; cancel: string; action: string };
    updating: { title: string; lead: string };
    late: { title: string; lead: string };
    done?: { title: string; lead: string };
    failed: {
      title: string;
      restored: string;
      not_restored?: string;
      retry: string;
      continue: string;
      card: string;
      row: string;
    };
    current: string;
    phone: { update: string; behind: string; testflight: string };
  };
  failure: { detail: string | null; previous_version_available: boolean } | null;
  machine_failure: {
    title: string;
    phone_title: string;
    phone_lead: string;
    can_retry: boolean;
  } | null;
}
export interface UpdateCardFacts {
  state: UpdateState;
  allowed_actions: readonly UpdateAction[];
  available: { app_sha: string; compatibility?: ClientCompatibility } | null;
  attempt: UpdateAttemptView | null;
  app_sha: string;
  detail: string | null;
  interruption: UpdateInterruption;
  machines: readonly MachineUpdateState[];
  available_machines: readonly MachineUpdateState[];
  client_versions: readonly ClientIdentity[];
  writes_admitted?: boolean;
}
export interface ReleasePageView {
  /** The name of the release, for example its date. */
  release: string;
  line: string;
  /** An update brought it, and nobody opened or closed it on any device. */
  waits: boolean;
}
export interface UpdateStatusView extends UpdateCardFacts {
  agent_programs?: AgentProgramReport[];
  writes_admitted: boolean;
  write_pause_reason: 'update' | 'move' | null;
  deadline_at: string | null;
  card: UpdateCardView;
  /** Null for a release without a page. An older server sends nothing. */
  release_page?: ReleasePageView | null;
  lost_sign_ins?: LostSignIn[];
  /** The move of this home to its new folder went back. `again`: the next Update tries it. */
  kept_folder?: { id: string; again: boolean } | null;
}

/** An account that was signed in before the last Update. */
export interface LostSignIn {
  machine_id: string;
  machine: string;
  backend_key: string;
  /** The name of the agent, as `Claude`. */
  agent: string;
  account_id: string;
  name: string;
}
export interface AgentProgramReport {
  machine_id: string;
  name: string;
  state: 'away' | 'machine' | 'checking' | 'done';
  note?: string;
  programs: {
    backend_key: string;
    result: string;
    /** What the person must know about the result, such as why it failed. */
    step?: string;
    name: string;
    state:
      | 'updated'
      | 'models_failed'
      | 'unchanged'
      | 'failed'
      | 'manual'
      | 'waiting'
      | 'updating'
      | 'cancelled';
    retry_id?: string;
  }[];
}
