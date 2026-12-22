// The real steps of sharing a home on this Mac: Tailscale's own tool, the home's API and the
// app's data folder. home_sharing.ts holds the order and the checks.
import { net } from 'electron';
import { setTimeout as pause } from 'node:timers/promises';
import type { HomeSharingPurpose } from './bridge';
import { desktopIdentityHeaders } from './client_identity';
import type { SharingPlan, SharingSteps } from './home_sharing';
import { readJson, removeJson, writeJson } from './stored_json';
import { readTailscaleStatus, runTailscale } from './tailscale';

const PENDING_FILE = 'home_sharing.json';
const REQUEST_TIMEOUT_MS = 10_000;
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

/**
 * Ask the home at `address` for a join command with an empty body. The empty body never makes a
 * machine. The owner gets a validation error for it. A caller that the home does not know as
 * the owner gets `agent_forbidden`. Reads cannot tell the two apart: anyone may read.
 */
async function ownerAnswer(address: string): Promise<'owner' | 'refused' | null> {
  const response = await request(`${address}/api/machines/join-command`, { method: 'POST', body: '{}' });
  const body = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
  return body?.error?.code === 'validation' ? 'owner' : body?.error?.code === 'agent_forbidden' ? 'refused' : null;
}

function request(url: string, init: RequestInit = {}): Promise<Response> {
  return net.fetch(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { ...desktopIdentityHeaders(), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
}

/** The steps for the home at `home`, a loopback address. `switchTo` belongs to the app's main process. */
export function macSharingSteps(
  home: string,
  purpose: HomeSharingPurpose,
  switchTo: (origin: string) => Promise<void>,
): SharingSteps {
  return {
    home,
    status: readTailscaleStatus,
    async serveStatus() {
      const result = await runTailscale(['serve', 'status', '--json'], REQUEST_TIMEOUT_MS);
      try { return JSON.parse(result.output) as unknown; } catch { return null; }
    },
    pending() {
      const pending = pendingHomeSharing();
      return pending?.home === home ? { login: pending.login, origin: pending.origin } : null;
    },
    remember(plan) {
      if (plan) writeJson(PENDING_FILE, { ...plan, home, purpose } satisfies PendingHomeSharing);
      else removeJson(PENDING_FILE);
    },
    async setHome(plan) {
      try {
        const response = await request(`${home}/api/machines/home-address`, { method: 'POST', body: JSON.stringify(plan) });
        if (response.ok) return null;
        const body = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
        return typeof body?.error?.message === 'string' ? body.error.message : `Regular Staff answered ${response.status}.`;
      } catch (error) {
        return `Regular Staff did not answer: ${(error as Error).message}`;
      }
    },
    loopbackOwner: () => ownerAnswer(home),
    async serve() {
      const result = await runTailscale(['serve', '--bg', '--https=443', home], SERVE_TIMEOUT_MS);
      return result.ok ? null : result.output || 'Tailscale gave no reason.';
    },
    ownerAnswersAt: async (origin) => await ownerAnswer(origin) === 'owner',
    switchTo,
    wait: (ms) => pause(ms),
  };
}
