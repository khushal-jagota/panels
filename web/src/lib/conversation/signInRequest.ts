/** Sign in from a failed turn.
 *
 * A turn that failed because its agent is signed out offers Sign in. The press names the
 * conversation's backend and machine, which its pane carries, and the app's one sign-in sheet
 * opens with only that machine ticked (SignInSheetHost). A client without the sheet still has
 * the failure's own words, which say where to sign in.
 */

export const SIGN_IN_REQUEST_EVENT = "regular-staff:sign-in";
export type SignInRequest = { backendKey: string; machineId: string | null };

export function requestSignIn(from: Element | null): void {
  const pane = from?.closest<HTMLElement>("[data-conversation-pane]");
  const backendKey = pane?.dataset.conversationBackend;
  if (!backendKey) return;
  const detail: SignInRequest = { backendKey, machineId: pane?.dataset.conversationMachine ?? null };
  window.dispatchEvent(new CustomEvent<SignInRequest>(SIGN_IN_REQUEST_EVENT, { detail }));
}
