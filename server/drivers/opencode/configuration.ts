import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { join } from 'node:path';
import { provider_isolation } from '../core/provider_isolation.ts';

/**
 * OpenCode keeps `auth.json` and its session database under its data root, and derives data, state,
 * cache and global config from the XDG base variables (opencode v1.19.6
 * `packages/core/src/global.ts`: `data = join(xdgData, "opencode")`, `state = join(xdgState,
 * "opencode")`, `cache = join(xdgCache, "opencode")`, `config = join(xdgConfig, "opencode")`;
 * `packages/opencode/src/auth/index.ts`: `join(Global.Path.data, "auth.json")`). `make()` then
 * overrides config with `OPENCODE_CONFIG_DIR` when set. Moving only `OPENCODE_CONFIG_DIR` leaves
 * credentials, sessions, cache and global config in the shared account.
 *
 * The machine-owned directory for an isolated OpenCode provider is `<providers>/opencode`. Within
 * it we give each XDG base its own private subroot, because OpenCode appends `opencode` to each of
 * them; a shared parent would place disposable cache beside credentials and history. We keep
 * `OPENCODE_CONFIG_DIR` on the machine-owned directory itself so the installer's linked skills, laid
 * down there, stay in place, and we point `XDG_CONFIG_HOME` at a private subroot so any read of
 * `Global.Path.config` stays private too. These overrides are the sole writer of these variables in
 * the isolated child (the start identity carries no XDG), so a conflicting host value cannot win.
 *
 * Resulting isolated paths under `<providers>/opencode` (= `home`):
 *   OPENCODE_CONFIG_DIR = home                         (config + linked skills)
 *   XDG_CONFIG_HOME     = home/xdg-config  -> config   home/xdg-config/opencode
 *   XDG_DATA_HOME       = home/xdg-data    -> data     home/xdg-data/opencode (auth.json, sessions)
 *   XDG_STATE_HOME      = home/xdg-state   -> state    home/xdg-state/opencode
 *   XDG_CACHE_HOME      = home/xdg-cache   -> cache    home/xdg-cache/opencode
 */
export const OPENCODE_ISOLATED_DIRECTORY_NAME = 'opencode';

export class OpencodeIsolationRefused extends Error {}

export function configuration(
  environment: Readonly<NodeJS.ProcessEnv>,
): (readonly [string, string])[] {
  const isolation = provider_isolation(
    environment,
    'OPENCODE_CONFIG_DIR',
    OPENCODE_ISOLATED_DIRECTORY_NAME,
  );
  if (isolation.kind === 'error')
    throw new OpencodeIsolationRefused(
      `refusing to launch OpenCode rather than risk the shared account: ${isolation.reason}`,
    );
  if (isolation.kind === 'isolated') {
    const home = isolation.home;
    return [
      ['OPENCODE_CONFIG_DIR', home],
      ['XDG_CONFIG_HOME', join(home, 'xdg-config')],
      ['XDG_DATA_HOME', join(home, 'xdg-data')],
      ['XDG_STATE_HOME', join(home, 'xdg-state')],
      ['XDG_CACHE_HOME', join(home, 'xdg-cache')],
    ];
  }
  // Not isolated: pass through a normal or custom account's own config and data, unchanged.
  return [
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_CONFIG',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
  ].flatMap((name) => (environment[name] ? [[name, environment[name]!] as const] : []));
}

export function sign_in_error(error: unknown): string | null {
  return error instanceof RequestError && error.code === -32000
    ? 'OpenCode requires provider authentication. Run `opencode auth login` on this machine.'
    : null;
}
