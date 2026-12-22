/** What one ACP agent tells the shared ACP backend child. A Panels-sized subset of T3's flavor. */
import type {
  CreateElicitationRequest,
  ElicitationContentValue,
  SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import type { UserInputAnswer, UserInputQuestion } from '../../conversation/events.ts';
import type { BackendCapabilities } from '../core/capabilities.ts';

/** One decoded interactive form: the questions a person answers, and the way back to the wire. */
export interface DecodedElicitationForm {
  readonly questions: readonly UserInputQuestion[];
  /**
   * Map the person's ordered answers to the wire `content`, or null when an answer does not fit
   * this form: an ambiguous combination, an unknown option, or an attachment the wire cannot carry.
   * A null is refused, not guessed, so the question stays open and correctable.
   */
  encode(answers: readonly UserInputAnswer[]): Record<string, ElicitationContentValue> | null;
}
/** One agent's interactive-form vocabulary. The shared ACP layer owns transport and lifecycle. */
export interface AcpElicitation {
  /** Advertise `elicitation.form` at initialize, so this agent raises interactive questions. */
  readonly advertise_form: boolean;
  /** Decode a form request into Panels questions, or null when the shape is unsupported. */
  decode(request: CreateElicitationRequest): DecodedElicitationForm | null;
}

export { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
/** The agent's command and its own environment values. The base adds the shared rest. */
export interface AcpLaunch {
  readonly argv: readonly string[];
  readonly environment_overrides: readonly (readonly [string, string])[];
  /** Host environment before the system variable filter. Defaults to process.env. */
  readonly inherited_environment?: Readonly<NodeJS.ProcessEnv>;
}
/** Taken before a prompt is written. Read once the agent has answered that prompt `end_turn`. */
export interface AcpPromptOutcomeWatch {
  /** The failure the agent reported only outside the ACP stream, or null. */
  failure(): Promise<string | null>;
}
export interface AcpFlavor {
  /** The agent's display name, used in the base's own error text. */
  readonly label: string;
  /** Check durable session state before the agent can open or change it. */
  check_resume?(
    session_id: string,
    environment: Readonly<NodeJS.ProcessEnv>,
    start: ResolvedConversationStart,
  ): Promise<void>;
  /** Older ACP agents expose models separately from config options. Fixed: no change in a session. */
  session_models?(response: unknown, session_id: string): { current: string; fixed?: boolean };
  readonly use_agent_defaults?: boolean;
  /**
   * True when the agent ignores file links (`resource_link` blocks). The base then refuses a
   * prompt that carries a file attachment, before it sends any part or changes the model, so the
   * file is never dropped in silence. Leave it unset for an agent that reads file links.
   */
  readonly ignores_file_links?: boolean;
  /** An ordinary ACP load alone says nothing about work in another process. */
  turn_ends_with_process?(agent: { name: string; version: string }): boolean;
  /** A candidate async tool. It becomes background work only if it outlives its prompt. */
  background_task_description?(update: SessionNotification['update']): string | null;
  /** True for the agent's call that schedules a timer. The call stays open while the timer lives. */
  schedules_native_timer?(update: SessionNotification['update']): boolean;
  /**
   * Called once for each child start, before anything is spawned. It may check the agent first,
   * such as its CLI floor; a throw fails the start with `BackendSpawnFailed`.
   */
  launch(start: ResolvedConversationStart): AcpLaunch | Promise<AcpLaunch>;
  /**
   * The signed-out text when this agent error means the agent needs a sign-in, else null. A
   * start that fails this way does not start; a prompt that fails this way fails its turn with
   * this text.
   */
  requires_sign_in?(error: unknown): string | null;
  /** A turn whose agent sends nothing for this long fails, and its child is not reused. */
  readonly prompt_inactivity_timeout_ms?: number;
  /**
   * ACP has no end for a turn the agent starts by itself. Such a turn ends, completed, once the
   * agent is quiet this long with no tool call running and no ask waiting.
   */
  readonly agent_turn_quiet_end_ms?: number;
  /** Corrects a turn that the agent ended `end_turn` from a source outside the ACP stream. */
  watch_prompt_outcome?(session_id: string): AcpPromptOutcomeWatch;
  /**
   * How this agent raises interactive questions over ACP elicitation. Unset means the agent is
   * never offered `elicitation.form`, and any form it sends anyway is cancelled. The vendor form
   * schema lives here, in the agent's own driver, not in the shared ACP layer.
   */
  readonly elicitation?: AcpElicitation;
}

/**
 * The text a signed-out agent's failure carries: the flavor's own words, then where the person
 * signs in again without a terminal. Null when the error is not a sign-in failure.
 */
export function signed_out_text(flavor: AcpFlavor, error: unknown): string | null {
  const signed_out = flavor.requires_sign_in?.(error);
  return signed_out ? `${signed_out} Or sign in from Settings → Backends in Regular Staff.` : null;
}
