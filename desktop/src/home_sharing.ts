import { words } from './this_computer/system';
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
 * changes, the remaining steps need no owner authority and can run again. What Tailscale
 * already shares is read again just before Serve starts, on every run, because Serve replaces
 * an entry without a question.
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
  /** Hosts and ports that are open to the whole internet. */
  AllowFunnel?: Record<string, unknown>;
  /** What `tailscale serve` shares without `--bg`, for as long as each command runs. */
  Foreground?: Record<string, ServeStatus | undefined>;
};
/** What Tailscale shares on this Mac, or null when the app could not read it. */
export type ServeReading = { config: unknown } | null;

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
 * must change. Serve already sending port 443 of this Mac to the same home counts as ready, also
 * under this Mac's old name: that entry stays beside the new one and harms nothing.
 * A reading that failed is never an empty one.
 */
export function sharingPlan(status: unknown, serve: ServeReading, target: string): SharingPlan | HomeSharingResult {
  const mac = thisMacInTailscale(status);
  if ('kind' in mac) return mac;
  const value = status as Status;
  const host = new URL(mac.origin).host;
  const certificates = Array.isArray(value.CertDomains) && value.CertDomains.includes(host);
  if (value.CurrentTailnet?.MagicDNSEnabled !== true || !certificates) return { kind: 'https-off', settings: TAILSCALE_DNS_SETTINGS };
  if (typeof serve?.config !== 'object' || serve.config === null)
    return { kind: 'problem', problem: `The app could not read what Tailscale shares on this ${words.computer}. Try again.` };
  const shared = serve.config as ServeStatus;
  const foreground = Object.values(shared.Foreground ?? {}).some((session) => session && usesHttps(session));
  const names = Object.keys(shared.Web ?? {}).filter((address) => address.endsWith(':443')).map((address) => address.slice(0, -4));
  const onlyThisHome = names.length > 0 && names.every((name) => servesOnly(shared, name, target));
  if (foreground || (usesHttps(shared) && !onlyThisHome))
    return { kind: 'problem', problem: `Tailscale already uses this ${words.computer}’s address for something else. Turn that off, then try again.` };
  return mac;
}

/** This Mac's Tailscale account and address, or what the person must change first. */
export function thisMacInTailscale(status: unknown): SharingPlan | HomeSharingResult {
  const value = (typeof status === 'object' && status !== null ? status : {}) as Status;
  if (value.BackendState !== 'Running')
    return { kind: 'problem', problem: 'Tailscale is not on. Open Tailscale, sign in, and try again.' };
  const self = value.Self;
  if (Array.isArray(self?.Tags) && self.Tags.length > 0)
    return { kind: 'problem', problem: `This ${words.computer} is tagged in Tailscale, so Tailscale cannot say who is calling. Remove its tags in the Tailscale admin console.` };
  const login = typeof self?.UserID === 'number' ? value.User?.[String(self.UserID)]?.LoginName : undefined;
  const host = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '';
  if (typeof login !== 'string' || !login || !host.endsWith('.ts.net'))
    return { kind: 'problem', problem: `Tailscale did not give this ${words.computer}’s account and address. Open Tailscale, sign in, and try again.` };
  return { login, origin: `https://${host}` };
}

/** The home trusts only one login. Under another account it would never answer as the owner. */
function otherAccount(login: string): HomeSharingResult {
  return { kind: 'problem', changed: true, problem: `Sharing started with the Tailscale account ${login}. Sign in to Tailscale with that account, then try again.` };
}

/** The home's address as Serve gets it and as it is compared. Serve can write `localhost` as `127.0.0.1`. */
export function serveTarget(address: string): string {
  return address.replace(/^http:\/\/localhost(?=[:/]|$)/i, 'http://127.0.0.1');
}

function usesHttps(serve: ServeStatus): boolean {
  return serve.TCP?.['443'] !== undefined || Object.keys(serve.Web ?? {}).some((address) => address.endsWith(':443'));
}

/** Whether Serve sends this Mac's HTTPS address to the home and nothing else, and only inside the tailnet. */
function servesOnly(serve: ServeStatus, host: string, target: string): boolean {
  const served = onlyTarget(serve, host);
  return served !== null && serveTarget(served) === serveTarget(target);
}

function onlyTarget(serve: ServeStatus, host: string): string | null {
  if (serve.AllowFunnel?.[`${host}:443`]) return null;
  const handlers = Object.entries(serve.Web?.[`${host}:443`]?.Handlers ?? {});
  return handlers.length === 1 && handlers[0]![0] === '/' ? String(handlers[0]![1]?.Proxy) : null;
}

/** Where Serve on this Mac sends all of an address, or null. Tailscale keeps the entry of an old name. */
export function servedFrom(serve: ServeReading, origin: string): string | null {
  const config = serve?.config;
  return typeof config === 'object' && config !== null ? onlyTarget(config, new URL(origin).host) : null;
}

/** What the sequence needs from the Mac, Tailscale and the home. Tests supply their own. */
export interface SharingSteps {
  /** The loopback address that the app holds for the home, such as http://127.0.0.1:8767. */
  readonly home: string;
  /** Whether the app still holds this home. Remove can end that during a run. */
  inUse(): boolean;
  status(): Promise<unknown>;
  serveStatus(): Promise<ServeReading>;
  /** A sharing that stopped after the home changed, or null. */
  pending(): SharingPlan | null;
  remember(plan: SharingPlan | null): void;
  /**
   * Ask the home to take the settings and restart. `unknown`: the answer was lost, so the home
   * can have taken them or not.
   */
  setHome(plan: SharingPlan): Promise<{ kind: 'taken' | 'unknown' } | { kind: 'refused'; problem: string }>;
  /**
   * How the home answers owner work on loopback: as the owner before the settings, refused once
   * it trusts only Tailscale, or null when it does not answer.
   */
  loopbackOwner(): Promise<'owner' | 'refused' | null>;
  /** The address that the home has now, or null when it does not answer. */
  homeAddress(): Promise<string | null>;
  /**
   * Ask the home to take this Mac's new name, or to confirm the one it has. It reads Tailscale
   * itself. `account`: it trusts another login than Tailscale on this Mac has now.
   */
  takeName(origin: string): Promise<{ kind: 'taken' | 'unknown' } | { kind: 'refused'; problem: string } | { kind: 'account'; login: string }>;
  /** Run `tailscale serve` for the home. Null on success, or what Tailscale printed. */
  serve(): Promise<string | null>;
  /** Whether this same home answers at its Tailscale address and knows this caller as the owner. */
  ownerAnswersAt(origin: string): Promise<boolean>;
  /** Use the Tailscale address from now on, with the same session. */
  switchTo(origin: string): Promise<void>;
  wait(ms: number): Promise<void>;
  /** A clock in milliseconds, for the limits below. */
  now(): number;
}

/** The home answers its first requests again within the supervisor's 60-second stop limit. */
export const RESTART_WAIT_MS = 90_000;
/** Tailscale fetches this Mac's certificate on the first HTTPS request, which can take a while. */
export const ADDRESS_WAIT_MS = 60_000;
const POLL_MS = 1_000;

async function until(steps: SharingSteps, limit: number, check: () => Promise<boolean>): Promise<boolean> {
  // One check can take seconds, so the limit is time, not a number of checks.
  const end = steps.now() + limit;
  for (;;) {
    if (await check().catch(() => false)) return true;
    if (steps.now() >= end) return false;
    await steps.wait(POLL_MS);
  }
}

/**
 * Run the sequence, or continue one that stopped after the home changed. `asked` is false when
 * setup continues by itself: then a home that never changed is not shared without the person.
 *
 * A kept plan with an address that the home does not have is a new name of this Mac that the person
 * accepted. The home takes it here, before Serve shares it.
 */
export async function shareHome(steps: SharingSteps, asked = true): Promise<HomeSharingResult> {
  const kept = steps.pending();
  let plan = kept;
  // A home that still knows loopback as the owner never took the settings, for example after a
  // reinstall. Its stopped run would wait forever, so start again. The kept plan
  // stays until a new one replaces it: the home can have the settings and restart late, and then
  // that plan is the way back in.
  if (plan && await steps.loopbackOwner().catch(() => null) === 'owner') {
    if (!asked) return { kind: 'ask' };
    plan = null;
  }
  if (!plan) {
    const found = sharingPlan(await steps.status(), await steps.serveStatus(), steps.home);
    if ('kind' in found) return found;
    plan = found;
    // From here the home can lose its loopback owner. Keep the plan, so a later run finishes it.
    steps.remember(plan);
    const answer = await steps.setHome(plan);
    // Only a real refusal says that the home did not change. After a lost answer, the wait below tells.
    if (answer.kind === 'refused') {
      steps.remember(kept);
      return { kind: 'problem', problem: answer.problem };
    }
  }
  let owner: 'owner' | 'refused' | null = null;
  if (!await until(steps, RESTART_WAIT_MS, async () => (owner = await steps.loopbackOwner()) === 'refused'))
    return owner === 'owner'
      ? { kind: 'problem', problem: 'Regular Staff did not confirm the change. Try again.' }
      : NOT_BACK;
  if (!steps.inUse()) return LEFT_HOME;
  const status = await steps.status();
  const mac = thisMacInTailscale(status);
  if (!('kind' in mac) && mac.login !== plan.login) return otherAccount(plan.login);
  const held = await steps.homeAddress();
  if (!held) return NOT_BACK;
  if (!('kind' in mac) && mac.origin !== held && mac.origin !== plan.origin)
    return { kind: 'renamed', changed: true, rename: { home: steps.home, from: held, to: mac.origin } };
  const now = sharingPlan(status, await steps.serveStatus(), steps.home);
  if ('kind' in now) return now.kind === 'problem' || now.kind === 'https-off' ? { ...now, changed: true } : now;
  // The old name can be back, so from here only `now` counts, not the plan.
  if (kept) {
    const answer = await steps.takeName(now.origin);
    if (answer.kind === 'account') {
      // The plan had the account of Tailscale now. The next try must look for the home's own.
      steps.remember({ ...plan, login: answer.login });
      return otherAccount(answer.login);
    }
    if (now.origin !== held) {
      if (answer.kind === 'refused') return oldNameWorks(held, now.origin, answer.problem);
      if (!await until(steps, RESTART_WAIT_MS, async () => await steps.homeAddress() === now.origin))
        return oldNameWorks(held, now.origin, 'Regular Staff did not take the new name.');
    }
  }
  const printed = await steps.serve();
  if (printed !== null) return { kind: 'problem', changed: true, problem: `Tailscale could not start sharing: ${printed}` };
  if (!await until(steps, ADDRESS_WAIT_MS, () => steps.ownerAnswersAt(now.origin)))
    return { kind: 'problem', changed: true, problem: `Regular Staff does not answer at ${now.origin} yet. Try again in a minute.` };
  if (!steps.inUse()) return LEFT_HOME;
  await steps.switchTo(now.origin);
  steps.remember(null);
  return { kind: 'shared', address: now.origin };
}

/** The home has its old address, so the old name always brings it back. */
function oldNameWorks(old: string, now: string, problem: string): HomeSharingResult {
  const [before, after] = [new URL(old).host, new URL(now).host];
  const short = before.split('.')[0]!;
  const name = short === after.split('.')[0] ? before : short;
  return { kind: 'problem', changed: true, problem: `${problem} Try again. If that does not help, give this ${words.computer} its old name, ${name}, again in Tailscale, then try again.` };
}

const NOT_BACK: HomeSharingResult = { kind: 'problem', changed: true, problem: 'Regular Staff did not come back after its restart. Check that it is running, then try again.' };
const LEFT_HOME: HomeSharingResult = { kind: 'problem', problem: 'The app now uses a different server, so sharing stopped.' };
