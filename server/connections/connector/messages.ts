/** Private messages between the home and its connector process. */
/** The last refusal that a service gave during one call. Null if no service refused. */
export interface ServiceRefusal {
  status: number;
  /** Seconds or a date, as the service wrote it. */
  retry_after: string | null;
}
export interface ConnectorSetup {
  kind: 'setup';
  directory: string;
  public_origin: string;
  encryption_key: string;
}
export interface ConnectorCall {
  kind: 'call';
  id: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | null;
}
export type ConnectorMessage = ConnectorSetup | ConnectorCall;
export type ConnectorReply =
  | { kind: 'ready' }
  | { kind: 'refused'; message: string }
  | { kind: 'answer'; id: number; status: number; body: string; refusal: ServiceRefusal | null }
  | { kind: 'broken'; id: number; message: string };
