/**
 * A home on a Mac takes its Tailscale settings from the Mac app, which read them from Tailscale.
 *
 * These are the three trusted ingress settings of ops/mac-home/installation.md, section 4. The
 * home writes them into its own config file, which only it knows, and then restarts through its
 * supervisor, because the settings are read at start. A config file that fails to load would
 * stop the home from starting again, so the new file is loaded once before it replaces the old.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { parse } from 'yaml';
import { loadConfig, type Config } from '../core/config.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { request_control } from '../lifecycle/control.ts';

/** What the Mac app sends: the Tailscale login to trust and the home's Tailscale HTTPS origin. */
export interface HomeAddressSettings {
  login: string;
  origin: string;
}

const INGRESS_VARIABLES = [
  'REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER',
  'REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN',
  'REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN',
];

function refuse(message: string): never {
  throw new PlannerError('validation', message);
}

export function home_address_settings(body: unknown): HomeAddressSettings {
  if (
    !is_record(body) ||
    Object.keys(body).sort().join() !== 'login,origin' ||
    typeof body.login !== 'string' ||
    typeof body.origin !== 'string'
  )
    refuse('Send the Tailscale login and the Tailscale HTTPS address');
  const { login, origin } = body;
  if (!login.trim() || /\s/.test(login)) refuse('The Tailscale login is not valid');
  let host = '';
  try {
    const url = new URL(origin);
    if (url.protocol === 'https:' && url.origin === origin) host = url.hostname;
  } catch {
    // Refused below.
  }
  if (!host.endsWith('.ts.net')) refuse('The address must be the home’s Tailscale HTTPS address');
  return { login, origin };
}

/**
 * Add the settings to the home's config file, keeping its other entries. The caller restarts
 * the home. `environment` is the home's own: its values outrank the file's.
 */
export function write_home_address(
  config: Config,
  config_path: string,
  settings: HomeAddressSettings,
  environment: NodeJS.ProcessEnv,
): void {
  if (config.trusted_ingress_provider !== null)
    refuse('This home already trusts a Tailscale login. Change it in its config file.');
  write_settings(config_path, environment, {
    trusted_ingress_provider: 'tailscale',
    trusted_ingress_allowed_login: settings.login,
    trusted_ingress_canonical_origin: settings.origin,
  });
}

function write_settings(
  config_path: string,
  environment: NodeJS.ProcessEnv,
  settings: Record<string, string>,
): void {
  if (INGRESS_VARIABLES.some((name) => environment[name] !== undefined))
    refuse('This home takes its Tailscale settings from its service environment');
  const text = readFileSync(config_path, 'utf8');
  const current: unknown = parse(text) ?? {};
  if (!is_record(current)) refuse('The home’s config file is not a mapping');
  const next = `${config_path}.next`;
  writeFileSync(next, JSON.stringify({ ...current, ...settings }, null, 2) + '\n', { mode: 0o600 });
  try {
    loadConfig(next, { ...environment });
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  renameSync(next, config_path);
}

/** Take the Mac's new Tailscale name. The trusted login stays as it is. */
export function write_home_name(
  config_path: string,
  origin: string,
  environment: NodeJS.ProcessEnv,
): void {
  write_settings(config_path, environment, { trusted_ingress_canonical_origin: origin });
}

/** The home answers this and then restarts through its supervisor, which reads the settings. */
export function restart_after(
  reply: FastifyReply,
  control_socket: string,
  failed: () => void = () => {},
): void {
  reply.raw.once('finish', () => {
    request_control(control_socket, { version: 1, operation: 'restart' }).catch(
      (error: unknown) => {
        console.warn('home restart after the Tailscale settings failed', error);
        failed();
      },
    );
  });
}

/** The config file and the supervisor's socket, which the service gives the home. */
export function restart_paths(): { config_path: string; control_socket: string } {
  const config_path = process.env.REGULAR_STAFF_CONFIG_PATH;
  const control_socket = process.env.REGULAR_STAFF_SERVER_CONTROL_SOCKET;
  if (!config_path || !control_socket)
    refuse('This home cannot restart itself to take the settings');
  return { config_path, control_socket };
}

/** A browser names the page's origin or site on each write, and the app's own call has neither. */
export function refuse_page(request: FastifyRequest): void {
  const site = request.headers['sec-fetch-site'];
  if (request.headers.origin !== undefined || (site !== undefined && site !== 'none'))
    throw new PlannerError('agent_forbidden', 'A page cannot set the address of this home');
}
