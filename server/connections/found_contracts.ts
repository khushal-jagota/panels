/** Shared contracts for MCP connections discovered on joined computers. */

type FoundConnectionKind = 'remote' | 'local' | 'account_tool' | 'plugin_server';

/** See `drivers/core/manifest.ts`. */
type OldCopyWay = 'off' | 'refused' | 'tools_refused' | 'not_loaded' | 'stays';

/** The server of one service that agent programs still have in their own files. */
export interface OldCopyView {
  /** The User turned it on again for the staff. */
  readonly on: boolean;
  /** Names of programs. The switch works for the first three lists. */
  readonly off: readonly string[];
  readonly refused: readonly string[];
  readonly tools_refused: readonly string[];
  readonly stays: readonly string[];
  /** An agent that runs now can still have it, although the switch is off. */
  readonly in_a_run: boolean;
}

export type FoundKeyState = 'in_file' | 'in_env' | 'in_address' | 'elsewhere' | 'none' | 'stays';

/** Secret-free summary returned by a computer scan. Never holds keys, header values, or full URLs. */
export interface FoundConnectionItem {
  readonly id: string;
  readonly name: string;
  readonly program: string;
  readonly host: string | null;
  readonly kind: FoundConnectionKind;
  readonly key_state: FoundKeyState;
  readonly revision: string;
  /** One-way SHA-256 fingerprint of (host + normalized key/endpoint) for deduplication across programs and reloads. */
  readonly key_hash?: string;
  /** Project folder names when scoped to one or more projects (e.g. ["garden-site"]). */
  readonly projects?: readonly string[];
  /** Account provider name for account tools ("Claude" or "ChatGPT"). */
  readonly account?: string;
  /** It stands in the file of another program. It has a row of its own there. */
  readonly borrowed?: boolean;
  /** What a run of Regular Staff can do about it on this computer. An older computer sends none. */
  readonly old_copy?: OldCopyWay;
  /** An agent that runs now started with it. */
  readonly in_a_run?: boolean;
}

export interface ObservedRuntimeTool {
  readonly program: string;
  readonly name: string;
  readonly kind: 'account_tool' | 'plugin_server';
  readonly account?: string;
}

export interface HeaderCopyEntry {
  readonly name: string;
  readonly prefix: string;
  readonly value: string;
}

/**
 * Secret-bearing payload sent ONLY over a direct HTTP call from machine to home after the User
 * presses Copy or Bring. Never logged, never stored in mailbox/journal/outbox, never written to disk.
 */
export interface ConnectionCopySecretPayload {
  readonly copy_token: string;
  readonly id: string;
  readonly revision: string;
  readonly name: string;
  readonly host: string;
  readonly endpoint: string;
  readonly endpoint_has_secret: boolean;
  /** Fingerprint of the address with the real key. */
  readonly key_hash: string;
  /** Fingerprint that the look gave for this row. It differs from key_hash if the file names a variable. */
  readonly found_hash: string;
  readonly headers: readonly HeaderCopyEntry[];
}

export interface FoundConnectionView {
  readonly id: string;
  readonly machine_id: string;
  readonly computer: string;
  /** All computers where this exact server+key was found (deduplicated). */
  readonly computers: readonly string[];
  readonly name: string;
  readonly program: string;
  /** All programs where this exact server+key was found (deduplicated). */
  readonly programs: readonly string[];
  readonly host: string | null;
  readonly kind: FoundConnectionKind;
  readonly key_state: FoundKeyState;
  readonly revision: string;
  readonly projects: readonly string[];
  readonly account: string | null;
  /** Matched catalog service if Regular Staff has a built-in connector for this server. */
  readonly known_service: { readonly service: string; readonly name: string } | null;
  /** Whether the User can press Copy directly on this row. */
  readonly copyable: boolean;
  /** True when Connections has it already. A key counts only if it is the same key. */
  readonly connected: boolean;
  /** Whether this row is GitHub (always uses our GitHub sign-in, never copies a key from file). */
  readonly is_github: boolean;
}

export interface UnreadableProgramNotice {
  readonly program: string;
  readonly computer: string;
}

/** A read that did not come back. macOS can wait for an answer on the screen of that computer. */
export interface WaitingReadNotice {
  readonly program: string;
  readonly folder: string | null;
  readonly computer: string;
}

/** An account of an agent program has the service too, and Regular Staff cannot switch it off. */
export interface AccountNotice {
  readonly account: string;
  readonly program: string;
}

export interface FoundConnectionsResponse {
  readonly items: readonly FoundConnectionView[];
  readonly away: readonly string[];
  readonly unreadable: readonly UnreadableProgramNotice[];
  readonly waiting: readonly WaitingReadNotice[];
  readonly account_notices: Readonly<Record<string, AccountNotice>>;
  /** For each connected service. */
  readonly old_copies: Readonly<Record<string, OldCopyView>>;
}
