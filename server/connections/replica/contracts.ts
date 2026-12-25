import type { AccountFacts } from '../permissions/logic/decide.ts';

/** One login as a row for the empty store of a machine. `value` is the login itself, as JSON. */
export interface CopiedLogin {
  id: string;
  service: string;
  connection_name: string;
  value: string;
}
/** A service with an MCP address, as the row of the connector. It holds no secret. */
export type CopiedMcpService = Record<string, string | number | null>;
export interface CopiedAccount extends AccountFacts {
  account_id: string;
  name: string | null;
  auth_type: string;
  updated_at: number;
  connector_service: string;
  mcp_address: string | null;
  /** Null: this login stays on the home, so its actions wait for the home. */
  login: CopiedLogin | null;
  /** The login that a program of ours adds itself, such as the one for `git`. */
  program_login: string | null;
}
/** One action of an agent on a machine whose home was away. It has no input and no result. */
export interface DoneAlone {
  at: number;
  /** Null for a command run. */
  conversation_id: string | null;
  account_id: string;
  /** Null for a request outside the list of tools. */
  tool: string | null;
}
/** What a machine needs to use the connections while the home is away. */
export interface Replica {
  /** Rows of another connector version cannot go into the store of a machine. */
  connector_version: string;
  dangerous_mode: boolean;
  accounts: CopiedAccount[];
  mcp_services: CopiedMcpService[];
  /** By service: what its program must know beside the login. */
  programs: Record<string, unknown>;
}
