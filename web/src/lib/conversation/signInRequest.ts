export const SIGN_IN_REQUEST_EVENT = "regular-staff:sign-in";
export type SignInRequest = { backendKey: string; machineId: string | null; /** Absent: the first account, which is the machine's own login. */ accountId?: string };

export function requestSignIn(from: Element | null): void {
  const pane = from?.closest<HTMLElement>("[data-conversation-pane]");
  const backendKey = pane?.dataset.conversationBackend;
  if (!backendKey) return;
  const detail: SignInRequest = { backendKey, machineId: pane?.dataset.conversationMachine ?? null, accountId: pane?.dataset.conversationAccount };
  window.dispatchEvent(new CustomEvent<SignInRequest>(SIGN_IN_REQUEST_EVENT, { detail }));
}
