/**
 * Share a home on this Mac with the person's other devices, through Tailscale Serve.
 *
 * This does section 4 of ops/mac-home/installation.md for the person. Tailscale supplies the
 * owner's login and this Mac's address, so nothing is typed. The order keeps the home safe:
 * Serve forwards callers to loopback, and until the home trusts only the Tailscale login it
 * treats every loopback caller as the owner. So the home takes its settings and restarts
 * first, the app checks that loopback is no longer the owner, and only then does Serve start.
 * After that the app itself must use the Tailscale address, where Serve names its login.
 *
 * Everything that can stop the sequence is checked before the home changes. After the home
 * changes, the remaining steps need no owner authority and can run again.
 */
import type { HomeSharingResult } from './bridge';

type Device = { DNSName?: unknown; UserID?: unknown; Tags?: unknown };
type Status = {
  BackendState?: unknown;
  Self?: Device;
  User?: Record<string, { LoginName?: unknown } | undefined>;
  CertDomains?: unknown;
  CurrentTailnet?: { MagicDNSEnabled?: unknown } | null;
};
type ServeStatus = {
  TCP?: Record<string, unknown>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown } | undefined> } | undefined>;
};

/** What the home takes: the login it trusts and the address other devices use. */
export interface SharingPlan {
  login: string;
  origin: string;
}

/** Where Tailscale turns on HTTPS certificates and MagicDNS for the account. */
export const TAILSCALE_DNS_SETTINGS = 'https://login.tailscale.com/admin/dns';

/**
 * Read the plan from `tailscale status --json` and `tailscale serve status --json`.
 * `target` is the loopback address that Serve must forward to. A problem says what the person
 * must change. Serve already sending port 443 of this Mac to the same home counts as ready.
 */
export function sharingPlan(status: unknown, serve: unknown, target: string): SharingPlan | HomeSharingResult {
  const value = (typeof status === 'object' && status !== null ? status : {}) as Status;
  if (value.BackendState !== 'Running')
    return { kind: 'problem', problem: 'Tailscale is not on. Open Tailscale, sign in, and try again.' };
  const self = value.Self;
  if (Array.isArray(self?.Tags) && self.Tags.length > 0)
    return { kind: 'problem', problem: 'This Mac is tagged in Tailscale, so Tailscale cannot say who is calling. Remove its tags in the Tailscale admin console.' };
  const login = typeof self?.UserID === 'number' ? value.User?.[String(self.UserID)]?.LoginName : undefined;
  const host = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '';
  if (typeof login !== 'string' || !login || !host.endsWith('.ts.net'))
    return { kind: 'problem', problem: 'Tailscale did not give this Mac’s account and address. Open Tailscale, sign in, and try again.' };
  const certificates = Array.isArray(value.CertDomains) && value.CertDomains.includes(host);
  if (value.CurrentTailnet?.MagicDNSEnabled !== true || !certificates) return { kind: 'https-off', settings: TAILSCALE_DNS_SETTINGS };
  const servePlan = (typeof serve === 'object' && serve !== null ? serve : {}) as ServeStatus;
  if (servePlan.TCP?.['443'] !== undefined && !servesOnly(servePlan, host, target))
    return { kind: 'problem', problem: 'Tailscale Serve already uses this Mac’s HTTPS address for something else. Remove it with tailscale serve, then try again.' };
  return { login, origin: `https://${host}` };
}

/** Whether Serve sends this Mac's HTTPS address, and nothing else on it, to the home. */
export function servesOnly(serve: unknown, host: string, target: string): boolean {
  const web = (serve as ServeStatus | null)?.Web?.[`${host}:443`];
  const handlers = Object.entries(web?.Handlers ?? {});
  return handlers.length === 1 && handlers[0]![0] === '/' && handlers[0]![1]?.Proxy === target;
}

/** What the sequence needs from the Mac, Tailscale and the home. Tests supply their own. */
export interface SharingSteps {
  /** The loopback address that the app holds for the home, such as http://127.0.0.1:8767. */
  readonly home: string;
  status(): Promise<unknown>;
  serveStatus(): Promise<unknown>;
  /** A sharing that stopped after the home changed, or null. */
  pending(): SharingPlan | null;
  remember(plan: SharingPlan | null): void;
  /** Ask the home to take the settings and restart. Null on success, or the home's problem. */
  setHome(plan: SharingPlan): Promise<string | null>;
  /**
   * How the home answers owner work on loopback: as the owner before the settings, refused once
   * it trusts only Tailscale, or null when it does not answer.
   */
  loopbackOwner(): Promise<'owner' | 'refused' | null>;
  /** Run `tailscale serve` for the home. Null on success, or what Tailscale printed. */
  serve(): Promise<string | null>;
  /** Whether the home answers at its Tailscale address and knows this caller as the owner. */
  ownerAnswersAt(origin: string): Promise<boolean>;
  /** Use the Tailscale address from now on, with the same session. */
  switchTo(origin: string): Promise<void>;
  wait(ms: number): Promise<void>;
}

/** The home answers its first requests again within the supervisor's 60-second stop limit. */
export const RESTART_WAIT_MS = 90_000;
/** Tailscale fetches this Mac's certificate on the first HTTPS request, which can take a while. */
export const ADDRESS_WAIT_MS = 60_000;
const POLL_MS = 1_000;

async function until(steps: SharingSteps, limit: number, check: () => Promise<boolean>): Promise<boolean> {
  for (let waited = 0; ; waited += POLL_MS) {
    if (await check().catch(() => false)) return true;
    if (waited >= limit) return false;
    await steps.wait(POLL_MS);
  }
}

/** Run the sequence, or continue one that stopped after the home changed. */
export async function shareHome(steps: SharingSteps): Promise<HomeSharingResult> {
  let plan = steps.pending();
  // A home that still knows loopback as the owner never took the settings, for example after a
  // reinstall. Its stopped run would wait forever, so start again.
  if (plan && await steps.loopbackOwner().catch(() => null) === 'owner') {
    steps.remember(null);
    plan = null;
  }
  if (!plan) {
    const found = sharingPlan(await steps.status(), await steps.serveStatus(), steps.home);
    if ('kind' in found) return found;
    plan = found;
    // From here the home can lose its loopback owner. Keep the plan, so a later run finishes it.
    steps.remember(plan);
    const refused = await steps.setHome(plan);
    if (refused !== null) {
      steps.remember(null);
      return { kind: 'problem', problem: refused };
    }
  }
  if (!await until(steps, RESTART_WAIT_MS, async () => await steps.loopbackOwner() === 'refused'))
    return { kind: 'problem', changed: true, problem: 'Regular Staff did not come back after its restart. Check that it is running, then try again.' };
  const printed = await steps.serve();
  if (printed !== null) return { kind: 'problem', changed: true, problem: `Tailscale Serve did not start: ${printed}` };
  if (!await until(steps, ADDRESS_WAIT_MS, () => steps.ownerAnswersAt(plan.origin)))
    return { kind: 'problem', changed: true, problem: `Regular Staff does not answer at ${plan.origin} yet. Try again in a minute.` };
  await steps.switchTo(plan.origin);
  steps.remember(null);
  return { kind: 'shared', address: plan.origin };
}
