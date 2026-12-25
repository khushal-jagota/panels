/** Private messages between the home and its connector process. */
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
  | { kind: 'answer'; id: number; status: number; body: string }
  | { kind: 'broken'; id: number; message: string };
