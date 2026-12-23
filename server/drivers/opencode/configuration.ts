import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { is_sign_in_error } from '../acp/sign_in_error.ts';
import { path_entry, provider_isolation } from '../core/provider_isolation.ts';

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
 * Each private XDG subroot, and the `opencode` store directory OpenCode creates beneath it, must be
 * a real directory under the isolated home or truly absent (created on first use). A link at any of
 * these reserved storage paths could redirect it to the shared account or collapse two of them
 * together (credentials beside cache), so any symlink - including a dangling one - is refused; a
 * real directory under the home cannot escape or collapse. Absence is allowed and distinguished
 * from a broken link by `path_entry`.
 */
function verify_private_storage(home: string): void {
  for (const [variable, subroot] of XDG_PRIVATE_SUBROOTS) {
    for (const path of [join(home, subroot), join(home, subroot, 'opencode')]) {
      const entry = path_entry(path);
      // Messages name the XDG variable only, never a raw filesystem path, so a refusal shown in
      // discovery or written to a log cannot leak an account path.
      if (entry === 'symlink')
        throw new OpencodeIsolationRefused(
          `OpenCode isolation is misconfigured: ${variable} storage is a link that could redirect or collapse it`,
        );
      if (entry === 'other')
        throw new OpencodeIsolationRefused(
          `OpenCode isolation is misconfigured: ${variable} storage is not a private directory`,
        );
    }
    if (variable === 'XDG_DATA_HOME') {
      // A linked credential file can still redirect writes inside a real store directory.
      try {
        const credentials = lstatSync(join(home, subroot, 'opencode', 'auth.json'), {
          throwIfNoEntry: false,
        });
        if (!credentials || (credentials.isFile() && credentials.nlink === 1)) continue;
      } catch {
        // Do not expose a path when the file cannot be inspected.
      }

      throw new OpencodeIsolationRefused(
        'OpenCode isolation is misconfigured: credential storage is not a private file',
      );
    }
  }
}

function settings_for(
  environment: Readonly<NodeJS.ProcessEnv>,
  include_config: boolean,
): (readonly [string, string])[] {
  const isolation = provider_isolation(
    environment,
    'OPENCODE_CONFIG_DIR',
    OPENCODE_ISOLATED_DIRECTORY_NAME,
  );
  if (isolation.kind === 'error')
    // `reason` is a fixed phrase with no filesystem path, safe to show in discovery and logs.
    throw new OpencodeIsolationRefused(
      `OpenCode isolation is misconfigured, refusing to use the shared account: ${isolation.reason}`,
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
    ...(include_config ? ['OPENCODE_CONFIG'] : []),
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
  ].flatMap((name) => (environment[name] ? [[name, environment[name]!] as const] : []));
}

export function configuration(environment: Readonly<NodeJS.ProcessEnv>) {
  return settings_for(environment, true);
}

export function storage_environment(environment: Readonly<NodeJS.ProcessEnv>) {
  return settings_for(environment, false);
}

export function sign_in_error(error: unknown): string | null {
  return is_sign_in_error(error)
    ? 'OpenCode requires provider authentication. Run `opencode auth login` on this machine.'
    : null;
}
