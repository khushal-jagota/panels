/** Whether a backend offers a sign-in, who it is signed in as on each machine, and how a
 * settled sign-in is reported.
 *
 * Whether to offer a sign-in at all is the server's answer: a backend whose driver can sign
 * in from Regular Staff says so on its card, and every other backend keeps the command-line
 * text it has always had. Offering a button that cannot work would be worse than nothing.
 */

import type { BackendSignIn, BackendSnapshot } from "./wire";

/**
 * Whether Panels can sign this backend in. Everything else keeps the command-line text. The
 * card need not name an account: an ACP agent's card names none while its login works.
 */
export function backendCanBeSignedIn(snapshot: BackendSnapshot): boolean {
  return snapshot.can_sign_in === true && snapshot.installed;
}

/**
 * Whether a signed-out backend gets a guided sign-in. Panels cannot drive the sign-in of
 * such a backend (Claude), so the owner runs its login command in their own terminal on
 * that machine and Panels reads the result.
 */
export function backendNeedsGuidedSignIn(snapshot: BackendSnapshot): boolean {
  return (
    snapshot.installed &&
    !snapshot.can_sign_in &&
    snapshot.identity?.status === "unauthenticated" &&
    Boolean(snapshot.identity.login_command)
  );
}

/** Whether a sign-in is still running, and so whether the page should keep watching it.
 *
 * Waiting for the browser's return address is still running: the page keeps asking, so it
 * sees the sign-in settle or end however the address arrives.
 */
export function signInIsPending(signIn: BackendSignIn | null): boolean {
  return signIn !== null && (signIn.state === "pending" || signIn.state === "awaiting_return_url");
}

/**
 * The sentence a settled sign-in is reported with.
 *
 * `unconfirmed` is the one worth reading twice: the backend reported success and Panels
 * could not see a usable new credential. It is neither signed in nor failed, and it says so.
 */
export function signInOutcome(signIn: BackendSignIn | null, label: string): string | null {
  if (signIn === null || signInIsPending(signIn)) return null;
  if (signIn.state === "confirmed") {
    return signIn.account_label === null
      ? "Signed in."
      : `Signed in as ${signIn.account_label}.`;
  }
  if (signIn.state === "unconfirmed") {
    return (
      signIn.detail ??
      `${label} reported a sign-in and Regular Staff could not confirm a usable credential.`
    );
  }
  return signIn.detail ?? "The sign-in ended.";
}

/**
 * Where a backend's login stands on one machine.
 *
 * - `in`: the card names a working login. An ACP agent's card names no account at all, so a
 *   clean model list counts, as the machine's sign-in engine also counts it.
 * - `out`: the agent says it is signed out.
 * - `unconfirmed`: a saved login Regular Staff cannot confirm, with the reason (an expired
 *   Codex token). A new sign-in fixes it.
 * - `unknown`: the card cannot say either way.
 */
export type MachineLogin =
  | { state: "in"; account: string | null }
  | { state: "out" | "unconfirmed" | "unknown" };
export function machineLogin(snapshot: BackendSnapshot): MachineLogin {
  const identity = snapshot.identity;
  if (identity?.status === "authenticated") return { state: "in", account: identity.account_label };
  if (identity?.status === "unauthenticated") return { state: "out" };
  if (identity?.status === "unknown") return identity.detail ? { state: "unconfirmed" } : { state: "unknown" };
  return snapshot.available_models.length > 0 && snapshot.diagnoses.length === 0
    ? { state: "in", account: null } : { state: "unknown" };
}
/** Whether a sign-in is the remedy on this machine: the agent is signed out, or its login
 *  cannot be confirmed. */
export function machineNeedsSignIn(snapshot: BackendSnapshot): boolean {
  const state = machineLogin(snapshot).state;
  return state === "out" || state === "unconfirmed";
}

export type MachineLoginEntry = {
  name: string;
  available: boolean;
  /** The backend's card on that machine; undefined when the machine does not run it. */
  snapshot: BackendSnapshot | undefined;
};
function names(list: readonly string[]): string {
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}
/**
 * Who a backend is signed in as, across machines, said once per state: "Signed in as
 * ana@work.example on Studio server and MacBook · Old laptop is away". Machines that do not
 * run the backend, and cards that cannot say, add nothing. A backend that no machine is known
 * to run says nothing about an away machine either. Null when nothing is known.
 */
export function loginSummary(entries: readonly MachineLoginEntry[]): string | null {
  if (!entries.some(entry => entry.snapshot?.installed)) return null;
  const groups = new Map<string, string[]>();
  const add = (text: string, name: string) => groups.set(text, [...(groups.get(text) ?? []), name]);
  for (const { name, available, snapshot } of entries) {
    if (!available) { add("away", name); continue; }
    if (snapshot === undefined || !snapshot.installed) continue;
    const login = machineLogin(snapshot);
    if (login.state === "in") add(login.account ? `Signed in as ${login.account}` : "Signed in", name);
    else if (login.state === "out") add("Signed out", name);
    else if (login.state === "unconfirmed") add("Sign-in not confirmed", name);
  }
  const parts = [...groups].map(([text, list]) =>
    text === "away" ? `${names(list)} ${list.length > 1 ? "are" : "is"} away` : `${text} on ${names(list)}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** One machine a backend row can act on: it runs the backend, and Regular Staff can sign it in. */
export type RowMachine = { machineId: string; available: boolean; snapshot: BackendSnapshot };
export type RowMenuItem = "switch" | "sign_out" | "sign_in_again";
/**
 * What a backend row offers, from where its login stands on each machine.
 *
 * - Sign in, as the primary action, while any available machine needs it. It ticks only those
 *   machines (`signIn`).
 * - A quiet menu while any available machine is not signed out: another account and sign-out,
 *   or, for an agent that cannot sign out, a fresh sign-in on those machines (`signedIn`).
 */
export function rowSignInActions(machines: readonly RowMachine[], signsOut: boolean): {
  signIn: Set<string>; signedIn: Set<string>; menu: RowMenuItem[];
} {
  const available = machines.filter(machine => machine.available);
  const signIn = new Set(available.filter(machine => machineNeedsSignIn(machine.snapshot)).map(machine => machine.machineId));
  const signedIn = new Set(available.filter(machine => machineLogin(machine.snapshot).state !== "out").map(machine => machine.machineId));
  const menu: RowMenuItem[] = signedIn.size === 0 ? [] : signsOut ? ["switch", "sign_out"] : ["sign_in_again"];
  return { signIn, signedIn, menu };
}
