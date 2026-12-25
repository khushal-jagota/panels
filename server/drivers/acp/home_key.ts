/** The key that the home gives an agent on a machine without a sign-in of its own. */
import { BackendSpawnFailed } from '../../conversation/backends/contracts.ts';
import type { AnyAgentDriver } from '../core/driver.ts';
import type { HomeSignInOnMachine } from '../core/executor.ts';

export interface AcpHomeKey {
  readonly on_machine: HomeSignInOnMachine;
  /** The words when the agent refuses the key. The home tests it again by itself. */
  readonly refused: string;
  /** Only for the process of the agent. This waits while the home is away. */
  environment(): Promise<readonly (readonly [string, string])[]>;
}

/** The words when only a new key helps. */
export const home_key_needed = ({ client: { label } }: AnyAgentDriver): string =>
  `The key for ${label} does not work any more. Put a new key in at the home.`;

/** Undefined for an agent that uses its own sign-in, or takes no key. */
export function acp_home_key(
  driver: AnyAgentDriver,
  on_machine: HomeSignInOnMachine | undefined,
): AcpHomeKey | undefined {
  const taken = driver.manifest.home_sign_in;
  if (on_machine === undefined || typeof taken !== 'object' || 'kind' in taken) return undefined;
  return {
    on_machine,
    refused: `${driver.client.label} did not accept the key of the home. If this happens again, put a new key in at the home.`,
    async environment() {
      const key = await on_machine.secret();
      if (key === null) throw new BackendSpawnFailed(home_key_needed(driver));
      return taken.environment_name === undefined ? [] : [[taken.environment_name, key]];
    },
  };
}
