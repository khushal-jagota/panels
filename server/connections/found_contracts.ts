/** Shared contracts for MCP connections discovered on joined computers. */

export type FoundConnectionKind = 'remote' | 'local' | 'account_tool' | 'plugin_server';

export type FoundKeyState = 'in_file' | 'in_env' | 'in_address' | 'elsewhere' | 'none' | 'stays';

/** Secret-free summary returned by a computer scan. Never holds keys, header values, or secret URLs. */
export interface FoundConnectionItem {
  readonly id: string;
  readonly name: string;
  readonly program: string;
  readonly host: string | null;
  readonly kind: FoundConnectionKind;
  readonly key_state: FoundKeyState;
  readonly revision: string;
  /** Safe address without query, userinfo, or key — present only for remote servers with no key in the URL. */
  readonly clean_address: string | null;
  /** Project folder names when scoped to one or more projects (e.g. ["garden-site"]). */
  readonly projects?: readonly string[];
  /** Account provider name for account tools ("Claude" or "ChatGPT"). */
  readonly account?: string;
}

export interface MachineFoundConnections {
  readonly items: readonly FoundConnectionItem[];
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
  readonly headers: readonly HeaderCopyEntry[];
  readonly no_auth: boolean;
}

export interface FoundConnectionView {
  readonly id: string;
  readonly machine_id: string;
  readonly computer: string;
  readonly name: string;
  readonly program: string;
  readonly host: string | null;
  readonly kind: FoundConnectionKind;
  readonly key_state: FoundKeyState;
  readonly revision: string;
  readonly clean_address: string | null;
  readonly projects: readonly string[];
  readonly account: string | null;
  /** Matched catalog service if Regular Staff has a built-in connector for this server. */
  readonly known_service: { readonly service: string; readonly name: string } | null;
  /** Whether the User can press Copy directly on this row. */
  readonly copyable: boolean;
  /** Whether this row is GitHub (always uses our GitHub sign-in, never copies a key from file). */
  readonly is_github: boolean;
}

export interface FoundConnectionsResponse {
  readonly items: readonly FoundConnectionView[];
  readonly away: readonly string[];
  readonly account_notices: Readonly<Record<string, string>>;
}
