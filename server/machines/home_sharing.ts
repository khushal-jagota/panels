/**
 * A home on a Mac takes its Tailscale settings from the Mac app, which read them from Tailscale.
 *
 * These are the three trusted ingress settings of ops/mac-home/installation.md, section 4. The
 * home writes them into its own config file, which only it knows, and then restarts through its
 * supervisor, because the settings are read at start. A config file that fails to load would
 * stop the home from starting again, so the new file is loaded once before it replaces the old.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadConfig, type Config } from '../core/config.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';

/** What the Mac app sends: the Tailscale login to trust and the home's Tailscale HTTPS origin. */
export interface HomeAddressSettings {
  login: string;
  origin: string;
}

const INGRESS_VARIABLES = [
  'PLAN_TRUSTED_INGRESS_PROVIDER',
  'PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN',
  'PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN',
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
  if (INGRESS_VARIABLES.some((name) => environment[name] !== undefined))
    refuse('This home takes its Tailscale settings from its service environment');
  const text = readFileSync(config_path, 'utf8');
  const current: unknown = parse(text) ?? {};
  if (!is_record(current)) refuse('The home’s config file is not a mapping');
  const next = `${config_path}.next`;
  writeFileSync(
    next,
    JSON.stringify(
      {
        ...current,
        trusted_ingress_provider: 'tailscale',
        trusted_ingress_allowed_login: settings.login,
        trusted_ingress_canonical_origin: settings.origin,
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  );
  try {
    loadConfig(next, { ...environment });
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  renameSync(next, config_path);
}
