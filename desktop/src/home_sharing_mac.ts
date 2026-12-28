// The real steps of sharing a home on this Mac: Tailscale's own tool, the home's API and the
// app's data folder. home_sharing.ts holds the order and the checks.
import { words } from './this_computer/system';
import { setTimeout as pause } from 'node:timers/promises';
import type { HomeRename, HomeSharingPurpose } from './bridge';
import { homeRequest, ownerAnswer, sameServerAt, sharedAddress } from './home_api';
import { servedFrom, serveTarget, thisMacInTailscale, type ServeReading, type SharingPlan, type SharingSteps } from './home_sharing';
import { isLoopbackAddress, localServerAddress, serverAddress } from './server_address';
import { readJson, removeJson, writeJson } from './stored_json';
import { readTailscaleStatus, runTailscale } from './tailscale';

const PENDING_FILE = 'home_sharing.json';
const STATUS_TIMEOUT_MS = 10_000;
/** `tailscale serve` waits for consent when HTTPS is off. The plan checks that first, so this only ends a stuck tool. */
const SERVE_TIMEOUT_MS = 30_000;

/** A sharing that stopped after the home changed: which home, for what, and its plan. */
export interface PendingHomeSharing extends SharingPlan {
  home: string;
  purpose: HomeSharingPurpose;
}

export function pendingHomeSharing(): PendingHomeSharing | null {
  return readJson<PendingHomeSharing>(PENDING_FILE);
}

/** Keep the plan of a sharing that did not finish, so that setup continues it. */
export function rememberHomeSharing(pending: PendingHomeSharing): void {
  writeJson(PENDING_FILE, pending);
}

/** This Mac's Tailscale account and address now, or null while Tailscale is off or tagged. */
export async function sharingFromThisMac(): Promise<SharingPlan | null> {
  const mac = thisMacInTailscale(await readTailscaleStatus());
  return 'kind' in mac ? null : mac;
}

async function readServe(): Promise<ServeReading> {
  const result = await runTailscale(['serve', 'status', '--json'], STATUS_TIMEOUT_MS);
  if (!result.ok) return null;
  // Tailscale prints null when it shares nothing yet.
  try { return { config: (JSON.parse(result.output) as unknown) ?? {} }; } catch { return null; }
}

/**
 * This Mac's new name, when its home still has the address `from`. Null while Tailscale is off or
 * its answer is not clear, and for an address with a port, which the home keeps. The home checks
 * the name itself before anything changes, so a home on this Mac needs no more proof here.
 */
export async function renameOfThisMac(from: string, home: string): Promise<HomeRename & SharingPlan | null> {
  const mac = await sharingFromThisMac();
  return mac && mac.origin !== from && !new URL(from).port ? { ...mac, home, from, to: mac.origin } : null;
}

/**
 * Where the home of this Mac's old address answers on this Mac. Serve keeps the entry of the old
 * name. A new install of Tailscale loses it, so the usual address is next. `served`: from the entry.
 */
export async function homeOfOldName(from: string): Promise<{ home: string; served: boolean }> {
  const served = servedFrom(await readServe(), from);
  return served && isLoopbackAddress(served) ? { home: served, served: true } : { home: localServerAddress(), served: false };
}

/** Whether Tailscale shows this address as another device now. */
export async function isAnotherDevice(origin: string): Promise<boolean> {
  const status = await readTailscaleStatus() as { Peer?: Record<string, { DNSName?: unknown } | undefined> | null } | null;
  const name = `${new URL(origin).hostname}.`;
  return Object.values(status?.Peer ?? {}).some((peer) => peer?.DNSName === name);
}

/** What to do for a shared home that the app cannot reach, when it cannot ask about a new name. */
export async function howToReachShared(shared: string): Promise<string> {
  const status = await readTailscaleStatus() as { BackendState?: unknown } | null;
  return status?.BackendState === 'Running'
    ? `This Regular Staff is shared as ${new URL(shared).host} in Tailscale, but it does not answer there. Give this ${words.computer} that name again in Tailscale, then try again.`
    : 'This Regular Staff is shared through Tailscale. Open Tailscale, sign in, then try again.';
}

/** Drop the plan: the app leaves this home, so a later home must not be shared by it. */
export function forgetHomeSharing(): void {
  removeJson(PENDING_FILE);
}

/** The steps for the home at `home`, a loopback address. `switchTo` belongs to the app's main process. */
export function macSharingSteps(
  home: string,
  purpose: HomeSharingPurpose,
  switchTo: (origin: string) => Promise<void>,
): SharingSteps {
  return {
    home,
    inUse: () => serverAddress() === home,
    status: readTailscaleStatus,
    serveStatus: readServe,
    pending() {
      const pending = pendingHomeSharing();
      return pending?.home === home ? { login: pending.login, origin: pending.origin } : null;
    },
    remember(plan) {
      if (plan) rememberHomeSharing({ ...plan, home, purpose });
      else forgetHomeSharing();
    },
    async setHome(plan) {
      try {
        const response = await homeRequest(`${home}/api/machines/home-address`, { method: 'POST', body: JSON.stringify(plan) });
        if (response.ok) return { kind: 'taken' };
        const body = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
        // A home that took this plan from an earlier request refuses it now, and gives its address.
        if (await sharedAddress(home) === plan.origin) return { kind: 'taken' };
        return { kind: 'refused', problem: typeof body?.error?.message === 'string' ? body.error.message : `Regular Staff answered ${response.status}.` };
      } catch {
        return { kind: 'unknown' };
      }
    },
    homeAddress: () => sharedAddress(home).catch(() => null),
    async takeName(origin) {
      try {
        const response = await homeRequest(`${home}/api/machines/home-address/renamed`, { method: 'POST', body: JSON.stringify({ origin }) });
        if (response.ok) return { kind: 'taken' };
        const body = await response.json().catch(() => null) as { error?: { message?: unknown; detail?: { trusted_login?: unknown } } } | null;
        const login = body?.error?.detail?.trusted_login;
        if (typeof login === 'string') return { kind: 'account', login };
        return { kind: 'refused', problem: typeof body?.error?.message === 'string' ? body.error.message : `Regular Staff answered ${response.status}.` };
      } catch {
        return { kind: 'unknown' };
      }
    },
    loopbackOwner: () => ownerAnswer(home),
    async serve() {
      const result = await runTailscale(['serve', '--bg', '--https=443', serveTarget(home)], SERVE_TIMEOUT_MS);
      return result.ok ? null : result.reason;
    },
    ownerAnswersAt: async (origin) => await ownerAnswer(origin) === 'owner' && await sameServerAt(home, origin),
    switchTo,
    wait: (ms) => pause(ms),
    now: () => performance.now(),
  };
}
