import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { isolated_provider_home } from '../core/provider_isolation.ts';

/**
 * OpenCode keeps `auth.json` and its session database under its data root, and derives that root
 * from the XDG base variables (opencode v1.19.6 `packages/core/src/global.ts`:
 * `data = join(xdgData, "opencode")`; `packages/opencode/src/auth/index.ts`:
 * `join(Global.Path.data, "auth.json")`). Moving only `OPENCODE_CONFIG_DIR` leaves credentials and
 * sessions in the shared account. For an isolated provider, point the data, state and cache roots
 * at the isolated home, and keep `OPENCODE_CONFIG_DIR` on it so config and linked skills stay where
 * the installer placed them. Config is governed by `OPENCODE_CONFIG_DIR`, so `XDG_CONFIG_HOME` is
 * not needed. Every resolved root then lies inside the one machine-owned directory.
 */
const XDG_STATE_ROOTS = ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'] as const;

export function configuration(
  environment: Readonly<NodeJS.ProcessEnv>,
): (readonly [string, string])[] {
  const isolated = isolated_provider_home(environment, 'OPENCODE_CONFIG_DIR');
  if (isolated !== null)
    return [
      ['OPENCODE_CONFIG_DIR', isolated],
      ...XDG_STATE_ROOTS.map((name) => [name, isolated] as const),
    ];
  // Not isolated: pass through a normal account's own config and data, unchanged.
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
