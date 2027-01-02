import type { ConnectAttempt, ConnectionAccount, ConnectionPermission, ConnectStarted, ServiceSetup, ToolChoice } from "../../../../server/shared/connections";
import type { CardAnswer } from "../../../../server/shared/connection_answers";
import type { ConnectionCardRowBody } from "../../../../server/shared/conversationView";
import type { Snippet } from "svelte";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

const ROOT = "/api/connections";
/** An MCP server or a slow service can take this long to answer the first time. */
const CONNECT_LIMIT_MS = 60_000;

export const CONNECT_EVENT = "regular-staff:connect-service";
export type ConnectRequest = {
  /** Null asks for the address of a service that is not in the list. */
  service: string | null;
  name: string;
  /** The account that signs in again. */
  account?: Pick<ConnectionAccount, "account_id" | "name" | "auth_type"> & { state?: ConnectionAccount["state"] };
  /** The caller cannot use an account that is connected with a pasted key. */
  withoutKey?: boolean;
  /** Pre-filled MCP address when opening from a discovered connection. */
  mcpAddress?: string;
  /** Preferred starting way when opening from a discovered connection. */
  initialWay?: "sign_in" | "key";
  /** The header that takes the key, if it is not the usual one. */
  headerName?: string;
  /** The row on a computer that this finishes. Its account then belongs to that row. */
  found?: { machine_id: string; id: string };
  /** The address can hold the key itself. */
  keyOptional?: boolean;
  onconnected?: () => void;
  /** Says why the person must do something here. */
  note?: string;
  /** The right on the Mac that `connected` waits for. Only for iMessage. */
  right?: "disk" | "contacts";
  /** Stands above Done when the service is connected, and gets the ID of its account. */
  connected?: Snippet<[string]>;
};
/** Opens the one connect sheet, from any screen. */
export function connectService(request: ConnectRequest): void {
  window.dispatchEvent(new CustomEvent<ConnectRequest>(CONNECT_EVENT, { detail: request }));
}
export function signInAgain(account: ConnectionAccount): void {
  connectService({ service: account.service, name: account.service_name, account });
}
/** An account that is signed out signs in again. Without one, a new account connects. */
export function connectGitHub(accounts: readonly ConnectionAccount[]): void {
  const stopped = accounts.find(({ service, state }) => service === "github" && state !== "active");
  if (stopped) signInAgain(stopped); else connectService({ service: "github", name: "GitHub" });
}

export type ConnectTarget = { service: string } | { mcp_address: string };
export const readSetup = (service: string): Promise<ServiceSetup> =>
  fetchJson(`${ROOT}/services/${encodeURIComponent(service)}/setup`, { limitMs: CONNECT_LIMIT_MS });
export const startSignIn = (body: ConnectTarget & { found?: ConnectRequest["found"]; account_id?: string; client?: Record<string, string>; setup_of?: string }): Promise<ConnectStarted> =>
  fetchJson(`${ROOT}/sign-ins`, { method: "POST", body, limitMs: CONNECT_LIMIT_MS });
export const readAttempt = (attemptId: string): Promise<ConnectAttempt> => fetchJson(`${ROOT}/sign-ins/${attemptId}`);
/** Null while it waits, and after it worked. */
export function attemptProblem({ state, message }: Pick<ConnectAttempt, "state" | "message">): string | null {
  switch (state) {
    case "not_approved": return "You did not approve. Nothing changed.";
    case "timed_out": return message ?? "The sign-in ran out of time.";
    case "failed": return message ?? "The service did not finish the sign-in.";
    default: return null;
  }
}
export const connectWithKey = (body: ConnectTarget & { found?: ConnectRequest["found"]; account_id?: string; auth_type: string; fields: Record<string, string>; header_name?: string }): Promise<ConnectionAccount> =>
  mutateJson(`${ROOT}/keys`, { method: "POST", body, limitMs: CONNECT_LIMIT_MS });
/** `ended` is false when the service did not confirm that the login ended there too. */
export const disconnect = (accountId: string): Promise<{ ended: boolean | null }> =>
  mutateJson(`${ROOT}/accounts/${accountId}`, { method: "DELETE", limitMs: CONNECT_LIMIT_MS });
/** The login of a GitHub code counts on every machine, and its end can reach the other logins of the person. */
export const disconnectQuestion = ({ service, auth_type, disconnect_note }: Pick<ConnectionAccount, "service" | "auth_type" | "disconnect_note">): string => {
  const question = service === "github" && auth_type === "short_code"
    ? "Disconnect GitHub on every machine? This can also sign out gh in your own terminals."
    : "Disconnect for every agent?";
  return disconnect_note ? `${question} ${disconnect_note}` : question;
};
export const letPeopleRead = (accountId: string, on: boolean): Promise<ConnectionAccount> =>
  mutateJson(`${ROOT}/accounts/${accountId}/people`, { method: "PUT", body: { on } });
export const changePermissions = (accountId: string, body: { permission?: ConnectionPermission; choices?: Record<string, ToolChoice> }): Promise<ConnectionAccount> =>
  mutateJson(`${ROOT}/accounts/${accountId}/permissions`, { method: "PATCH", body });
/** The script asks again. A built-in script is off until a person approves it again. */
export const takeBackScript = (accountId: string, approvalId: string): Promise<ConnectionAccount> =>
  mutateJson(`${ROOT}/accounts/${accountId}/scripts/${approvalId}`, { method: "DELETE" });
export const saveConnectionDangerousMode = (enabled: boolean): Promise<unknown> =>
  mutateJson(`${ROOT}/dangerous-mode`, { method: "PUT", body: { enabled } });
export type { CardAnswer };
export const answerCard = (cardId: string, answer: CardAnswer): Promise<ConnectionCardRowBody> =>
  mutateJson(`${ROOT}/cards/${cardId}/answer`, { method: "POST", body: { answer } });
export const undoChange = (cardId: string): Promise<ConnectionCardRowBody> => mutateJson(`${ROOT}/cards/${cardId}/undo`, { method: "POST", body: {} });
export const retryCardDelivery = (cardId: string): Promise<ConnectionCardRowBody> => mutateJson(`${ROOT}/cards/${cardId}/retry-delivery`, { method: "POST", body: {} });

export const PERMISSION_LABEL: Record<ConnectionPermission, string> = {
  none: "No permissions", changes: "Ask before changes", custom: "Custom",
};
