/** Private messages between the home and its connector process. */
/** The last refusal that a service gave during one call. Null if no service refused. */
export interface ServiceRefusal {
  status: number;
  /** Seconds or a date, as the service wrote it. */
  retry_after: string | null;
}
/** Names the login of a call. */
export const LOGIN_HEADER = 'x-oo-connector-app-id';
export interface ConnectorSetup {
  kind: 'setup';
  directory: string;
  public_origin: string;
  encryption_key: string;
  /** Only these services can renew a login here. Null: all of them. */
  renews_only: readonly string[] | null;
}
export interface ConnectorCall {
  kind: 'call';
  id: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | null;
  /** Renews this login, which ends at this time, and sends nothing else. */
  renews?: { login: string; expires_at: number };
  /** A file of the home that goes as a form, in place of the body. */
  file?: { path: string; name: string };
}
/** The process ends after its running calls, also after those that the home gave up. */
export interface ConnectorFinish {
  kind: 'finish';
}
export type ConnectorMessage =
  ConnectorSetup | ConnectorCall | ConnectorFinish | { kind: 'cancel'; id: number };
export type ConnectorReply =
  | { kind: 'ready' }
  | { kind: 'refused'; message: string }
  | {
      kind: 'answer';
      id: number;
      status: number;
      body: string;
      refusal: ServiceRefusal | null;
      /** A request went out and its answer did not come back. */
      unanswered: boolean;
      /** The input moved an address, so that request did not go out. */
      address_refused?: { after_change: boolean };
    }
  | { kind: 'broken'; id: number; message: string };
