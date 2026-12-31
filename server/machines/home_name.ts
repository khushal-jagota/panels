/**
 * A shared home takes the new Tailscale name of the machine that it runs on.
 *
 * After a rename the home answers to its old name only, which is dead, and it knows no owner on
 * loopback. So this one write needs no owner. The home does not believe the caller: it reads
 * Tailscale itself, and takes only its own current name, under the login that it already trusts.
 * Only a program on this machine can ask. Tailscale Serve also forwards to loopback, and it
 * writes `X-Forwarded-For` on each request, over any value of the sender.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../core/config.ts';
import { PlannerError } from '../core/contracts.ts';
import { FORWARDED_HEADERS } from '../core/http/middleware.ts';
import { is_record } from '../core/records.ts';
import { refuse_page, restart_after, restart_paths, write_home_name } from './home_sharing.ts';

/** The tool inside the Tailscale app, then Homebrew's. A service has no PATH that names them. */
export const TAILSCALE_TOOLS = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/opt/homebrew/bin/tailscale',
  '/usr/local/bin/tailscale',
];
const STATUS_TIMEOUT_MS = 5_000;
const FORWARDED = [...FORWARDED_HEADERS, 'tailscale-user-login'];

function refuse(message: string, detail: Record<string, unknown> = {}): never {
  throw new PlannerError('validation', message, detail);
}

function is_from_this_machine(request: FastifyRequest): boolean {
  const from = request.raw.socket.remoteAddress ?? '';
  return (
    (from === '::1' || /^(::ffff:)?127\./.test(from)) &&
    FORWARDED.every((name) => request.headers[name] === undefined)
  );
}

/** One tool's `status --json`. It exits non-zero while Tailscale is off, but still prints it. */
function read_status(tool: string): Promise<unknown> {
  return new Promise((resolve) => {
    execFile(
      tool,
      ['status', '--json'],
      {
        env: { ...process.env, TAILSCALE_BE_CLI: '1' },
        timeout: STATUS_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
      },
      (_error, stdout) => {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}

/** This machine's own login and address. Null when Tailscale is off, tagged or not clear. */
function own_place(status: unknown): { login: string; origin: string } | null {
  if (!is_record(status) || status.BackendState !== 'Running' || !is_record(status.Self))
    return null;
  const { DNSName, UserID, Tags } = status.Self;
  const user = is_record(status.User) ? status.User[String(UserID)] : null;
  const login = is_record(user) ? user.LoginName : null;
  const host = typeof DNSName === 'string' ? DNSName.replace(/\.$/, '').toLowerCase() : '';
  if ((Array.isArray(Tags) && Tags.length > 0) || typeof login !== 'string' || !login) return null;
  return host.endsWith('.ts.net') ? { login, origin: `https://${host}` } : null;
}

async function read_own_place(): Promise<{ login: string; origin: string } | null> {
  // Tests name a stand-in tool here, so they never ask the machine's real Tailscale.
  const stand_in = process.env.REGULAR_STAFF_TAILSCALE_CLI;
  for (const tool of stand_in ? [stand_in] : TAILSCALE_TOOLS.filter((path) => existsSync(path))) {
    const place = own_place(await read_status(tool));
    if (place) return place;
  }
  return null;
}

/** Outside the areas, because their admission needs an owner. */
export function install_home_name(app: FastifyInstance, config: Config): void {
  // The settings change only at the next start, so later calls find the old address here.
  let accepted: string | null = null;
  app.post('/api/machines/home-address/renamed', async (request, reply) => {
    refuse_page(request);
    if (!is_from_this_machine(request))
      throw new PlannerError('agent_forbidden', 'Only the machine of this home can give its name');
    const body = request.body;
    if (!is_record(body) || Object.keys(body).join() !== 'origin')
      refuse('Send the new Tailscale HTTPS address');
    if (config.trusted_ingress_provider !== 'tailscale')
      refuse('This home is not shared through Tailscale');
    const place = await read_own_place();
    if (place === null) refuse('Regular Staff could not read this Mac’s name in Tailscale.');
    const trusted_login = config.trusted_ingress_allowed_login;
    if (place.login !== trusted_login)
      refuse('Tailscale on this Mac uses another account.', { trusted_login });
    if (place.origin !== body.origin)
      refuse('Tailscale gives this Mac another name than the app does.');
    if (accepted !== null) {
      if (accepted !== place.origin) refuse('Regular Staff restarts now with another name.');
      return { restarting: true };
    }
    const present = config.trusted_ingress_canonical_origin!;
    if (place.origin === present) return { restarting: false };
    // The person chose the port. The plain name does not lead there.
    if (new URL(present).port) refuse('The address of Regular Staff has a port, so it stays.');
    const { config_path, control_socket } = restart_paths();
    write_home_name(config_path, place.origin, process.env);
    accepted = place.origin;
    restart_after(reply, control_socket, () => (accepted = null));
    return { restarting: true };
  });
}
