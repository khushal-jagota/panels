// Each change of the server that the app holds: a typed address, a new home on this Mac, a
// shared home's new address, and another server that took over the address the app holds. The
// main process supplies the window and its other parts.
import { words } from './this_computer/system';
import { followMove, movedServer, ownerAnswer, sameServerAt, serverIdentity, sharedAddress, type ServerIdentity } from './home_api';
import type { SharingPlan } from './home_sharing';
import { forgetHomeSharing, homeOfOldName, howToReachShared, isAnotherDevice, rememberHomeSharing, renameOfThisMac, sharingFromThisMac } from './home_sharing_mac';
import { lastSessionIdentity, lastSessionMove, lastSessionNamesServer, keepLastSessionFor, lastSessionIsFor, moveLastSession, noteLastSessionServer, storeNextServer } from './last_session';
import { forgetDesktopIdentity } from './client_identity';
import { checkServerAddress, isLoopbackAddress, serverAddress, type CheckedAddress } from './server_address';
import type { HomeRename, ServerAddressResult } from './bridge';

export interface ServerChangeHost {
  /** Whether sharing a home on this Mac runs now. */
  sharing(): boolean;
  /** Whether an update of this Mac or its server runs. A new address would stop it part way. */
  updating(): boolean;
  /** Whether the window shows the screens, not setup or an update. */
  screensOpen(): boolean;
  /** Show setup in place of the screens, which can write their data back while they are open. */
  leaveScreens(): Promise<void>;
  /** A change of server or Remove started or ended. The menu follows, because Change server address opens setup. */
  changeCounted(): void;
  /** The app holds another address or another server now. `followed`: the open screens stay, for the same server. */
  changed(followed?: boolean): void;
  /** Open the screens again, after another server took over the address. */
  reopen(): void;
}

let changing = 0;
/**
 * True from the person's choice of a server until its address is stored, while another server's
 * session is deleted, and while Remove erases the app. The screens stay closed.
 */
export function changingServer(): boolean {
  return changing > 0;
}

/** A count, because a change can start during an erase. */
export function countServerChange(by: 1 | -1, host: ServerChangeHost): void {
  changing += by;
  host.changeCounted();
}

/** How many sessions were deleted. A request from before the last one belongs to a deleted session. */
let deletedSessions = 0;

/** Leave the screens, then make the session belong to the server. False when the delete failed. */
async function changeSession(address: string, id: string | null, host: ServerChangeHost): Promise<boolean> {
  try {
    await host.leaveScreens();
    if (!await keepLastSessionFor(address, id)) deletedSessions += 1;
    return true;
  } catch {
    return false;
  }
}

/**
 * `plan`: what the home needs to answer again, when the app on this Mac can finish its sharing.
 * `rename`: the plan has this Mac's new name, which the person must accept.
 */
type AddressThatSaves = { ok: true; address: string } | { ok: false; problem: string; plan?: SharingPlan; rename?: HomeRename };

/**
 * The address where this Mac can save. A home that trusts only Tailscale knows no owner on this
 * Mac's own address, so use the Tailscale address that it gives, if this same home answers there.
 * When it does not answer and the address is this Mac's own, sharing did not finish or stopped.
 */
async function addressThatSaves(address: string): Promise<AddressThatSaves> {
  if (!isLoopbackAddress(address) || await ownerAnswer(address) !== 'refused') return { ok: true, address };
  const shared = await sharedAddress(address).catch(() => null);
  if (shared && await ownerAnswer(shared) === 'owner' && await sameServerAt(address, shared)) return { ok: true, address: shared };
  const renamed = shared ? await renameOfThisMac(shared, address) : null;
  if (renamed) {
    const { login, origin, ...rename } = renamed;
    return { ok: false, plan: { login, origin }, rename, problem: `This ${words.computer} is now ${new URL(origin).host} in Tailscale. Connect to Regular Staff on this ${words.computer} to use the new name.` };
  }
  const plan = shared ? await sharingFromThisMac() : null;
  if (plan?.origin === shared)
    return { ok: false, plan, problem: 'This Regular Staff works only through Tailscale, but it does not answer there. Continue sharing to use it.' };
  return { ok: false, problem: shared ? await howToReachShared(shared)
    : 'This Regular Staff is shared through Tailscale. Open Tailscale, sign in, then try again.' };
}

/** The address that last refused this Mac as removed. The next try there is the person's answer to it. */
let removedAt: string | null = null;

/** Whether the last try was at this address, and the person read there that this Mac was removed. */
export function saidRemovedAt(address: string | null): boolean {
  return address !== null && removedAt === address;
}

/** Check a typed address. A second try where this Mac was removed uses a new identity. */
async function checkTypedAddress(typed: string): Promise<CheckedAddress> {
  const answered = await checkServerAddress(typed);
  const removed = !answered.ok && answered.removed === true;
  const asked = removedAt === typed;
  removedAt = removed && !asked ? typed : null;
  if (!removed || !asked) return answered;
  forgetDesktopIdentity();
  return checkServerAddress(typed);
}

/**
 * Use a typed address. A different server's session is deleted before the address is stored. With
 * `continueSharing`, take a home whose sharing did not finish, and keep a plan to finish it.
 */
export async function switchServer(typed: string, host: ServerChangeHost, continueSharing = false): Promise<ServerAddressResult> {
  if (host.sharing())
    return { ok: false, problem: 'Sharing is still running. Wait for it to finish, then change the server.' };
  countServerChange(1, host);
  try {
    const answered = await checkTypedAddress(typed);
    if (!answered.ok) {
      const moved = answered.moved ? await movedServer(answered.moved) : null;
      return { ok: false, problem: answered.problem, ...moved };
    }
    const found = await addressThatSaves(answered.address);
    const plan = found.ok ? undefined : found.plan;
    if (!found.ok && !(plan && continueSharing))
      return { ok: false, problem: found.problem, ...(plan && { canContinueSharing: true }), ...(!found.ok && found.rename && { rename: found.rename }) };
    const address = found.ok ? found.address : answered.address;
    const before = losses;
    const identity = await serverIdentity(address);
    // It answered a moment ago. Nothing says yet whether the kept session is its own.
    if (identity.kind === 'away') return { ok: false, problem: 'No Regular Staff server answered. Try again.' };
    if (identity.kind === 'moved') return { ok: false, problem: `This Regular Staff moved to ${identity.address}. Try again.` };
    if (identity.kind === 'unknown' || identity.kind === 'update_needed') return { ok: false, problem: identity.problem };
    const previousId = lastSessionIdentity();
    const sameServer = lastSessionIsFor(address, identity.kind === 'known' ? identity.id : null);
    if (!await changeSession(address, identity.kind === 'known' ? identity.id : null, host))
      return { ok: false, problem: 'The app could not clear the data it kept for the last server.' };
    // The plan first: without it, the app opens the screens at an address where nothing can be saved.
    if (plan) rememberHomeSharing({ ...plan, home: address, purpose: !found.ok && found.rename ? 'rename' : 'computer' });
    storeNextServer(address, previousId, sameServer);
    if (!plan) forgetHomeSharing();
    if (losses === before) compared = address;
    host.changed();
    return { ok: true, address };
  } finally { countServerChange(-1, host); }
}

/** The same home now answers at its Tailscale address. Its session stays, as it is the same home. */
export async function moveToSharedAddress(origin: string, host: ServerChangeHost): Promise<void> {
  const previousId = lastSessionIdentity();
  moveLastSession(origin);
  storeNextServer(origin, previousId, true);
  host.changed();
}

/**
 * The held address says that its server moved. Go there if it is the session's own server, and
 * keep everything, as the screens never belonged to an address. Nothing goes to the new address
 * before it proves that. A quit between the two writes leaves the old address with a session that
 * still names this server, so the next start follows again.
 */
async function goToMovedServer(from: string, moved: Extract<ServerIdentity, { kind: 'moved' }>, host: ServerChangeHost): Promise<Comparison> {
  const id = lastSessionIdentity();
  // A session without an identity cannot tell its own server from another one. The person decides in setup.
  if (id === null || moved.id !== id || host.sharing() || host.updating()) return 'unknown';
  const before = losses;
  const place = await followMove(moved);
  if (!place || place.move < lastSessionMove()) return 'unknown';
  // The answer took time. The person can have chosen another server, or Remove can have erased this one.
  if (serverAddress() !== from || changingServer() || lastSessionIdentity() !== id || host.sharing() || host.updating()) return 'away';
  try {
    moveLastSession(place.address, place.move);
    storeNextServer(place.address, id, true);
  } catch { return 'away'; }
  forgetHomeSharing();
  if (losses === before && !place.updateNeeded) compared = place.address;
  host.changed(true);
  return place.updateNeeded ? 'update_needed' : 'same';
}

/** The address whose server was compared with the last session, since it last failed to answer. */
let compared: string | null = null;
let comparing: Promise<Comparison> | null = null;

/**
 * This Mac's new name in Tailscale, when the held address has the old one. Only the home of the
 * last session counts: it still answers on this Mac, with the same identity.
 */
export async function renamedHome(): Promise<HomeRename | null> {
  const from = serverAddress();
  if (!from || isLoopbackAddress(from) || compared === from) return null;
  const { home, served } = await homeOfOldName(from);
  const renamed = await renameOfThisMac(from, home);
  if (!renamed) return null;
  const { to } = renamed;
  const shared = await sharedAddress(home).catch(() => null);
  if (shared !== from && shared !== to) return null;
  const identity = await serverIdentity(home);
  if (identity.kind !== 'known' || identity.id !== lastSessionIdentity()) return null;
  // Without the entry, a loopback address can be a tunnel to the home of a device that is away.
  if (!served && await isAnotherDevice(from) && (await serverIdentity(from)).kind === 'away') return null;
  return { home, from, to };
}

/** How often the server was lost. A comparison from before the last time says nothing. */
let losses = 0;

/**
 * What the comparison found. `unknown`: something answers there, but it does not say who it is.
 * `update_needed`: a home answers there, but only a newer app. `replaced`: another server answers
 * there now, and the session is deleted.
 */
export type Comparison = 'same' | 'unknown' | 'update_needed' | 'away' | 'replaced';

/**
 * The server stopped answering, or the Mac slept. Another server can answer next, so compare again
 * first. Do not wait for a comparison that runs: its request can hang.
 */
export function serverLost(): void {
  compared = null;
  comparing = null;
  losses += 1;
}

/**
 * Whether the last session belongs to the server that answers at the held address. The screens'
 * requests wait for it, so another server never gets this one's drafts and waiting messages.
 * Nothing is deleted while the server is away or does not say who it is.
 */
export function compareServer(host: ServerChangeHost): Promise<Comparison> {
  const address = serverAddress();
  if (!address || compared === address) return Promise.resolve('same');
  if (comparing) return comparing;
  const run = compare(address, host).finally(() => { if (comparing === run) comparing = null; });
  comparing = run;
  return run;
}

/**
 * The address for a new live connection, or null while the session's own server does not answer
 * there. The page sends waiting messages over it, and opens it again after each loss and each
 * sleep, so it always compares. A home that needs a newer app closes the connection before the
 * page sends anything over it, and the page then shows the update prompt.
 */
export async function liveServerAddress(host: ServerChangeHost): Promise<string | null> {
  serverLost();
  const found = await compareServer(host);
  return found === 'same' || found === 'update_needed' ? serverAddress() : null;
}

async function compare(address: string, host: ServerChangeHost): Promise<Comparison> {
  const before = losses;
  const deleted = deletedSessions;
  const identity = await serverIdentity(address);
  // Another machine can take this Mac's old name. Then the session's own home is still on this Mac.
  const renamed = identity.kind === 'known' && !lastSessionIsFor(address, identity.id) && await renamedHome() !== null;
  // During a change no request goes out, and the change itself decides whose the session is.
  if (identity.kind === 'away' || serverAddress() !== address || changingServer()) return 'away';
  // An answer from before a loss can be another server's. A session deleted since then stays deleted.
  if (losses !== before && deleted === deletedSessions) {
    const again = await compareServer(host);
    if (deleted === deletedSessions) return again;
  }
  if (deleted !== deletedSessions) return 'replaced';
  if (identity.kind === 'update_needed') return 'update_needed';
  if (identity.kind === 'moved') return goToMovedServer(address, identity, host);
  // A server keeps its identity for good. Without it, this can be Tailscale or another program.
  if (identity.kind === 'unknown' || (identity.kind === 'none' && lastSessionIdentity())) return 'unknown';
  const id = identity.kind === 'known' ? identity.id : null;
  if (lastSessionIsFor(address, id)) {
    noteLastSessionServer(address, id, identity.kind === 'known' ? identity.move : 0);
    compared = address;
    return 'same';
  }
  if (renamed) return 'away';
  // Without a session that names another server, nothing says that the sharing plan is not this home's.
  const another = lastSessionNamesServer();
  const reopen = host.screensOpen();
  const previousId = lastSessionIdentity();
  countServerChange(1, host);
  try {
    if (!await changeSession(address, id, host)) return 'away';
    // The address stays, but what the app keeps for this server gets a name of its own.
    try { storeNextServer(address, previousId); } catch { return 'away'; }
  } finally { countServerChange(-1, host); }
  if (another) forgetHomeSharing();
  if (losses === before) compared = address;
  host.changed();
  if (reopen) host.reopen();
  return 'replaced';
}
