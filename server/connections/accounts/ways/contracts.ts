/** What Accounts knows of a way to sign in. How a service does it stays behind this. */
import type { ConnectedMac, ConnectStarted } from '../../../shared/connections.ts';
import type { ConnectorAuth } from '../../connector/client.ts';
import type { LoginRenewal } from '../../contracts.ts';
import type { AccountRow } from '../data.ts';

export interface NewLogin {
  readonly connector_service: string;
  readonly mcp_address: string | null;
  /** The ID and secret that the person made at the service. */
  readonly setup: Record<string, string> | null;
  /** The login in the connector. Null: the connector gets no copy, and `person` says whose it is. */
  readonly login_id: string | null;
  readonly person?: string;
  /** Null: the connector knows it. */
  readonly auth_type: string | null;
  /** The login itself, only for a service whose own program adds it to its requests. */
  readonly own_login: string | null;
  /** The account that has this login already, when the service gives no name for it. */
  readonly account_id?: string;
}
export type SignInState =
  | { readonly state: 'waiting' }
  | { readonly state: 'approved'; readonly login: NewLogin }
  | {
      readonly state: 'timed_out' | 'failed' | 'not_approved';
      /** For the person, when there is more to say than that it failed. */
      readonly message?: string;
    };
export interface StartedSignIn {
  readonly started: ConnectStarted;
  /** The mark that the service sends back with the person. */
  readonly oauth_state: string | null;
  /** Nobody comes back to the home from this sign-in, so the home must look itself. */
  readonly home_follows: boolean;
  poll(): Promise<SignInState>;
}
export interface SignInWanted {
  readonly service: string;
  readonly mcp_address: string | null;
  readonly setup: Record<string, string> | null;
}
export interface FieldsEntered {
  readonly service: string;
  readonly mcp_address: string | null;
  readonly auth_type: 'api_key' | 'custom_credential';
  readonly fields: Record<string, string>;
  /** The headers of an MCP address. An empty list means that it takes no key. */
  readonly mcp_headers?: readonly { readonly name: string; readonly prefix: string }[];
  /** Full secret-bearing MCP URL to store sealed in the connector credential store, never in plain text. */
  readonly mcp_sealed_endpoint?: string;
  /** Optional one-way fingerprint for deduplicating copied MCP accounts across reloads and machines. */
  readonly person?: string;
}
export interface WaysToSignIn {
  /** Those of the connector's ways that fit this service. */
  connected?(row: AccountRow): void;
  unavailable?(account_id: string): boolean;
  mac?(row: AccountRow): ConnectedMac | undefined;
  offered(ways: ConnectorAuth[]): ConnectorAuth[];
  start(wanted: SignInWanted, public_origin: string): Promise<StartedSignIn>;
  connect(entered: FieldsEntered): Promise<NewLogin>;
  /** Asks the service with a small read. Null if it has none that is safe to call alone. */
  works(row: AccountRow): Promise<boolean | null>;
  /**
   * Ends a login that no account uses now. False: the service did not confirm it. Null: there is
   * nothing to end, because a key belongs to the person.
   */
  end(row: AccountRow): Promise<boolean | null>;
  /** Whether `Disconnect` surely tries to end this login at the service. `others`: the other accounts. */
  can_end(row: AccountRow, others: readonly AccountRow[]): boolean;
  /** Ends a login that a newer sign-in replaced or outran, if the newer one surely stays alive. */
  end_replaced(row: Pick<AccountRow, 'auth_type' | 'sealed_login'>): Promise<void>;
  /** Only for a login that the home itself must renew. */
  renew?(login: string): Promise<LoginRenewal>;
}
