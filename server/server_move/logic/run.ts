import { name_list, SHOWN_NAMES } from '../../files/logic/name_list.ts';
import type { ServerLocation } from '../../server_link/contracts.ts';
import type {
  ServerMoveAttempt,
  ServerMoveHeldIdentity,
  ServerMoveHeldMarker,
  ServerMoveInstruction,
  ServerMoveLeftOut,
  ServerMovePhase,
  ServerMovePlatform,
  ServerMoveReport,
  ServerMoveRequest,
  ServerMoveView,
} from '../contracts.ts';
import {
  SERVER_MOVE_AWAKE_STEP_SECONDS,
  SERVER_MOVE_SILENCE_LIMIT_SECONDS,
} from '../configuration.ts';
import { SERVER_MOVE_ACTIVE_PHASES, SERVER_MOVE_PAUSE_LIMIT_SECONDS } from '../contracts.ts';

export const SERVER_MOVE_FAILABLE_PHASES: ReadonlySet<ServerMovePhase> = new Set([
  'preparing',
  'copying',
  'paused',
]);
export const SERVER_MOVE_HOLDING_PHASES: ReadonlySet<ServerMovePhase> = new Set([
  'paused',
  'committing',
  'moved',
]);

export const RESTARTED_DURING_MOVE =
  'Regular Staff restarted during the move, so the move stopped and nothing changed.';
export const PAUSE_TOO_LONG = `The pause got older than ${SERVER_MOVE_PAUSE_LIMIT_SECONDS} seconds before the switch.`;
export const TARGET_SILENT = `The new machine did not answer for ${SERVER_MOVE_SILENCE_LIMIT_SECONDS / 60} minutes, so the move stopped and nothing changed.`;
export const MOVE_BLOCKS_UPDATE = 'A server move is running. Update after it ends.';

/** The person wrote this command, so the move leaves it as it is. */
export function old_command_note(command: string): string {
  return `The command ${command} on this machine still opens the old server.`;
}

export function local_settings_note(names: readonly string[]): string {
  return `These settings name a service on the old machine, so the new server does not have them: ${names.join(', ')}.`;
}

export function left_out_list(paths: readonly string[]): { left_out?: ServerMoveLeftOut } {
  return paths.length === 0
    ? {}
    : { left_out: { count: paths.length, names: paths.slice(0, SHOWN_NAMES) } };
}
export function parse_left_out(value: unknown): ServerMoveLeftOut | undefined {
  const { count, names } = (value ?? {}) as Partial<Record<keyof ServerMoveLeftOut, unknown>>;
  if (!Number.isSafeInteger(count) || !Array.isArray(names)) return undefined;
  return { count: count as number, names: names.map(String).slice(0, SHOWN_NAMES) };
}
export function left_out_note({ count, names }: ServerMoveLeftOut): string {
  return `${count} ${count === 1 ? 'link or special file was' : 'links or special files were'} not copied to the new server. They stay on the old machine: ${name_list(names, count)}.`;
}

export interface ServerMoveStartFacts {
  readonly update_running: boolean;
  readonly move_running: boolean;
  readonly target_known: boolean;
  /** The target has the home mark. */
  readonly target_runs_server: boolean;
  readonly target_present: boolean;
  readonly target_revision: string | null;
  readonly target_platform: string | null;
  readonly server_revision: string | null;
  readonly server_active: boolean;
  /** Why the homes of moved agents hold the server here. */
  readonly homes_that_move: string | null;
  readonly requested_url: string;
  readonly own_addresses: readonly (string | null)[];
}

export function start_refusal(facts: ServerMoveStartFacts): string | null {
  if (facts.update_running) return 'An update is running. Move the server after it ends.';
  if (facts.move_running) return 'Another server move is running.';
  if (!facts.server_active) return 'This server has already moved.';
  if (facts.homes_that_move !== null) return facts.homes_that_move;
  if (!facts.target_known) return 'This machine is unknown.';
  if (facts.own_addresses.includes(facts.requested_url))
    return 'This address is the address of this server. Give the address of the new server.';
  if (facts.target_runs_server) return 'The server already runs on this machine.';
  if (facts.server_revision === null || !/^[0-9a-f]{40}$/.test(facts.server_revision))
    return 'This server has no released revision, so it has no package to move.';
  if (facts.target_platform !== 'linux' && facts.target_platform !== 'darwin')
    return 'This machine has no server package for its platform.';
  if (!facts.target_present) return 'This machine is away. Move the server when it is back.';
  if (facts.target_revision !== facts.server_revision)
    return 'The machine code on this machine is out of date or cannot move the server. Update it first.';
  return null;
}

/** A move also requires HTTPS, because the other machines reach the new server over it. */
export function parse_move_request(
  body: unknown,
  validate_address: (value: string) => string,
): ServerMoveRequest {
  if (body === null || typeof body !== 'object' || Array.isArray(body))
    throw new Error('A server move needs a server_url and a port.');
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some((key) => key !== 'server_url' && key !== 'port'))
    throw new Error('A server move takes only a server_url and a port.');
  if (typeof value.server_url !== 'string')
    throw new Error('The new server address must be an HTTPS origin.');
  let server_url: string;
  try {
    server_url = validate_address(value.server_url);
  } catch {
    throw new Error('The new server address must be an HTTPS origin.');
  }
  if (!server_url.startsWith('https:'))
    throw new Error('The new server address must be an HTTPS origin.');
  const port = value.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('The port must be a whole number from 1 to 65535.');
  return { server_url, port };
}

export function parse_move_report(body: unknown): ServerMoveReport {
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const value = body as Record<string, unknown>;
    if (value.state === 'checked') return { state: 'checked' };
    if (value.state === 'failed' && typeof value.reason === 'string' && value.reason.trim())
      return { state: 'failed', reason: value.reason.trim().slice(0, 2000) };
  }
  throw new Error("A move report is { state: 'checked' } or { state: 'failed', reason }.");
}

export function new_attempt(input: {
  readonly move_id: string;
  readonly target_machine_id: string;
  readonly request: ServerMoveRequest;
  readonly platform: ServerMovePlatform;
  readonly revision: string;
  readonly location: ServerLocation;
  readonly trusted_ingress: ServerMoveAttempt['trusted_ingress'];
  readonly settings: ServerMoveAttempt['settings'];
  readonly local_settings: ServerMoveAttempt['local_settings'];
  readonly now_ms: number;
}): ServerMoveAttempt {
  return {
    move_id: input.move_id,
    target_machine_id: input.target_machine_id,
    server_url: input.request.server_url,
    port: input.request.port,
    phase: 'preparing',
    failure: null,
    note: null,
    started_at_ms: input.now_ms,
    updated_at_ms: input.now_ms,
    platform: input.platform,
    revision: input.revision,
    server_id: input.location.server_id,
    move_number: input.location.move_number,
    package: null,
    trusted_ingress: input.trusted_ingress,
    settings: input.settings,
    local_settings: input.local_settings,
    paused_at_ms: null,
  };
}

/** The phase order. A failure can come only before committing. */
const NEXT: Readonly<Record<ServerMovePhase, readonly ServerMovePhase[]>> = {
  preparing: ['copying', 'failed'],
  copying: ['paused', 'failed'],
  paused: ['committing', 'failed'],
  committing: ['moved'],
  moved: [],
  failed: [],
};

export function transition(
  attempt: ServerMoveAttempt,
  phase: ServerMovePhase,
  now_ms: number,
  changes: Partial<Pick<ServerMoveAttempt, 'package' | 'failure'>> = {},
): ServerMoveAttempt {
  if (!NEXT[attempt.phase].includes(phase))
    throw new Error(`A server move cannot go from ${attempt.phase} to ${phase}.`);
  return { ...attempt, ...changes, phase, updated_at_ms: now_ms };
}

/** The pause limit counts from here. The phase stays copying until the copy is complete. */
export function pause_begun(attempt: ServerMoveAttempt, now_ms: number): ServerMoveAttempt {
  if (attempt.phase !== 'copying') throw new Error(`A ${attempt.phase} server move cannot pause.`);
  return { ...attempt, paused_at_ms: now_ms, updated_at_ms: now_ms };
}

export function view_of(attempt: ServerMoveAttempt): ServerMoveView {
  return {
    move_id: attempt.move_id,
    target_machine_id: attempt.target_machine_id,
    server_url: attempt.server_url,
    port: attempt.port,
    phase: attempt.phase,
    failure: attempt.failure,
    note: null,
    started_at_ms: attempt.started_at_ms,
    updated_at_ms: attempt.updated_at_ms,
  };
}

export function instruction_of(attempt: ServerMoveAttempt): ServerMoveInstruction {
  return {
    move_id: attempt.move_id,
    phase: attempt.phase,
    server_url: attempt.server_url,
    port: attempt.port,
    server_id: attempt.server_id,
    move_number: attempt.move_number,
    package: attempt.package,
    trusted_ingress: attempt.trusted_ingress,
    settings: attempt.settings,
    local_settings: attempt.local_settings,
  };
}

export function notice_applies(attempt: ServerMoveAttempt | null, machine_id: string): boolean {
  return (
    attempt !== null &&
    attempt.target_machine_id === machine_id &&
    SERVER_MOVE_ACTIVE_PHASES.has(attempt.phase)
  );
}

/** The instruction also tells a target that its run failed, so it cleans up. */
export function instruction_applies(
  attempt: ServerMoveAttempt | null,
  machine_id: string,
): boolean {
  return attempt !== null && attempt.target_machine_id === machine_id && attempt.phase !== 'moved';
}

export function pause_expired(attempt: ServerMoveAttempt, now_ms: number): boolean {
  return (
    SERVER_MOVE_FAILABLE_PHASES.has(attempt.phase) &&
    attempt.paused_at_ms !== null &&
    now_ms - attempt.paused_at_ms >= SERVER_MOVE_PAUSE_LIMIT_SECONDS * 1000
  );
}

/** Before the pause, a target that asks for nothing and takes no byte has stopped. */
export function target_silent(attempt: ServerMoveAttempt, silent_ms: number): boolean {
  return (
    SERVER_MOVE_FAILABLE_PHASES.has(attempt.phase) &&
    attempt.paused_at_ms === null &&
    silent_ms >= SERVER_MOVE_SILENCE_LIMIT_SECONDS * 1000
  );
}
/**
 * The time awake since the last check. A longer step is a sleep of this home, in which it heard
 * nobody. A clock that went back adds nothing.
 */
export function awake_ms(last_check_ms: number, now_ms: number): number {
  return Math.min(Math.max(0, now_ms - last_check_ms), SERVER_MOVE_AWAKE_STEP_SECONDS * 1000);
}

/**
 * Commit only when the new address answers for this server at the same move number, still active,
 * names this move as its held move, and the pause is within its limit.
 */
export function report_decision(
  attempt: ServerMoveAttempt,
  answer: ServerLocation | null,
  held: ServerMoveHeldIdentity | null,
  now_ms: number,
): { readonly commit: true } | { readonly commit: false; readonly reason: string } {
  if (attempt.phase !== 'paused')
    return { commit: false, reason: 'The move was not paused when the check arrived.' };
  if (pause_expired(attempt, now_ms)) return { commit: false, reason: PAUSE_TOO_LONG };
  if (answer === null)
    return { commit: false, reason: `The new address ${attempt.server_url} did not answer.` };
  if (
    answer.server_id !== attempt.server_id ||
    answer.move_number !== attempt.move_number ||
    answer.state !== 'active'
  )
    return {
      commit: false,
      reason: `The new address ${attempt.server_url} does not answer for this server.`,
    };
  // The old server answers its own server link the same way, so only the held identity proves
  // that the address reaches the new server.
  if (held?.move_id !== attempt.move_id)
    return {
      commit: false,
      reason: `The new address ${attempt.server_url} does not reach the held new server.`,
    };
  return { commit: true };
}

export function new_server_took_over(
  attempt: ServerMoveAttempt,
  answer: ServerLocation | null,
): boolean {
  return (
    answer !== null &&
    answer.server_id === attempt.server_id &&
    answer.move_number === attempt.move_number + 1 &&
    answer.state === 'active'
  );
}

export function startup_recovery(attempt: ServerMoveAttempt | null): 'fail' | 'probe' | 'none' {
  if (attempt === null) return 'none';
  if (SERVER_MOVE_FAILABLE_PHASES.has(attempt.phase)) return 'fail';
  return attempt.phase === 'committing' ? 'probe' : 'none';
}

export function held_commit_state(
  marker: ServerMoveHeldMarker,
  location: ServerLocation | null,
): 'commit' | 'done' {
  if (location === null || location.server_id !== marker.server_id)
    throw new Error('The copied record belongs to another server.');
  if (location.state !== 'active') throw new Error('The copied record is not active.');
  if (location.move_number === marker.move_number) return 'commit';
  if (location.move_number === marker.move_number + 1 && location.server_url === marker.server_url)
    return 'done';
  throw new Error('The copied record has another move number.');
}
