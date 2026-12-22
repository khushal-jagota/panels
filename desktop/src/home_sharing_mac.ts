// The real steps of sharing a home on this Mac: Tailscale's own tool, the home's API and the
// app's data folder. home_sharing.ts holds the order and the checks.
import { setTimeout as pause } from 'node:timers/promises';
import type { HomeSharingPurpose } from './bridge';
import { homeRequest, ownerAnswer, sameServerAt, sharedAddress } from './home_api';
import { serveTarget, thisMacInTailscale, type SharingPlan, type SharingSteps } from './home_sharing';
import { serverAddress } from './server_address';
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
    async serveStatus() {
      const result = await runTailscale(['serve', 'status', '--json'], STATUS_TIMEOUT_MS);
      if (!result.ok) return null;
      // Tailscale prints null when it shares nothing yet.
      try { return { config: (JSON.parse(result.output) as unknown) ?? {} }; } catch { return null; }
    },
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
