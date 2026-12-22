import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { join } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { provider_isolation, real_path } from '../core/provider_isolation.ts';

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

/** XDG base variable -> its private subroot name under the isolated home. */
const XDG_PRIVATE_SUBROOTS = [
  ['XDG_CONFIG_HOME', 'xdg-config'],
  ['XDG_DATA_HOME', 'xdg-data'],
  ['XDG_STATE_HOME', 'xdg-state'],
  ['XDG_CACHE_HOME', 'xdg-cache'],
] as const;

export class OpencodeIsolationRefused extends Error {}

/**
 * Each XDG subroot, and the `opencode` store directory OpenCode creates beneath it, must stay
 * physically inside the isolated home and must not collapse onto the home or onto each other. A
 * symlink that redirects a storage path back to the shared account (or ties two apart-by-design
 * stores together) is refused rather than silently honored.
 */
function verify_private_storage(home: string): void {
  const resolved: string[] = [];
  for (const [, subroot] of XDG_PRIVATE_SUBROOTS) {
    const root = join(home, subroot);
    const root_real = real_path(root);
    if (root_real !== null && (root_real === home || !path_is_within(home, root_real)))
      throw new OpencodeIsolationRefused(
        `isolated OpenCode storage ${root} resolves outside its private root: ${root_real}`,
      );
    const store = join(root, 'opencode');
    const store_real = real_path(store);
    if (store_real !== null && !path_is_within(home, store_real))
      throw new OpencodeIsolationRefused(
        `isolated OpenCode store ${store} resolves outside its private root: ${store_real}`,
      );
    resolved.push(root_real ?? root);
  }
  if (new Set(resolved).size !== resolved.length)
    throw new OpencodeIsolationRefused(
      'isolated OpenCode XDG roots collapse onto the same directory',
    );
}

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
    verify_private_storage(home);
    return [
      ['OPENCODE_CONFIG_DIR', home],
      ...XDG_PRIVATE_SUBROOTS.map(([name, subroot]) => [name, join(home, subroot)] as const),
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
