/** The key that the home gives an agent on a machine without a sign-in of its own. */
import { BackendSpawnFailed } from '../../conversation/backends/contracts.ts';
import type { AnyAgentDriver } from '../core/driver.ts';
import type { HomeSignInOnMachine } from '../core/executor.ts';

export interface AcpHomeKey {
  readonly on_machine: HomeSignInOnMachine;
  /** The words when only a new key helps. */
  readonly needed: string;
  /** The words when the agent refuses the key. The home tests it again by itself. */
  readonly refused: string;
  /** Only for the process of the agent. This waits while the home is away. */
  environment(): Promise<readonly (readonly [string, string])[]>;
}

/** Undefined for an agent that uses its own sign-in. */
export function acp_home_key(
  { client: { label }, manifest: { home_sign_in: taken } }: AnyAgentDriver,
  on_machine: HomeSignInOnMachine | undefined,
): AcpHomeKey | undefined {
  if (on_machine === undefined || typeof taken !== 'object') return undefined;
  const needed = `The key for ${label} does not work any more. Put a new key in at the home.`;
  return {
    on_machine,
    needed,
    refused: `${label} did not accept the key of the home. If this happens again, put a new key in at the home.`,
    async environment() {
      const key = await on_machine.secret();
      if (key === null) throw new BackendSpawnFailed(needed);
      return taken.environment_name === undefined ? [] : [[taken.environment_name, key]];
    },
  };
}
