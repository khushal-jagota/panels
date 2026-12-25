/** The card of an agent on a machine that uses the sign-ins of the home. */
import type { CatalogReader } from '../../conversation/snapshot/contracts.ts';
import { answer } from '../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../conversation/snapshot/identity.ts';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import type { HomeSignInOnMachine } from './executor.ts';
import { HOME_SIGN_IN_ENVIRONMENT_NAME } from './home_sign_in_addon.ts';
import type { DriverManifest } from './manifest.ts';
import type { DriverStatus } from './status.ts';

/** What `home_token` in an add-on of the agent reads. */
export const home_sign_in_environment = ({
  command,
  args,
}: HomeSignInOnMachine): readonly [string, string] => [
  HOME_SIGN_IN_ENVIRONMENT_NAME,
  JSON.stringify([command, ...args]),
];

/** `status` stays in use on each machine that has its own sign-in. */
export function with_home_sign_in(
  status: DriverStatus,
  agent: {
    readonly driver_kind: string;
    readonly manifest: DriverManifest;
    readonly read_catalog: CatalogReader;
    /** Such as `ChatGPT sign-in`. */
    readonly name: string;
    /** The words when only a person at the home can help. */
    readonly needed: string;
    readonly home_sign_in: () => HomeSignInOnMachine | undefined;
  },
): DriverStatus {
  const manifest = {
    ...agent.manifest,
    // The commands of an agent know only its own sign-in.
    status_recipe: {
      ...agent.manifest.status_recipe,
      identity_arguments: null,
      login_command: null,
    },
  };
  return {
    ...status,
    freshness_key(now) {
      const home_sign_in = agent.home_sign_in();
      if (home_sign_in === undefined) return status.freshness_key?.(now) ?? null;
      // The first card asks the home. A key that moves in that read would throw the card away.
      return home_sign_in.state === 'signed_out' ? 'home:signed_out' : 'home';
    },
    probe(context) {
      const home_sign_in = agent.home_sign_in();
      if (home_sign_in === undefined) return status.probe(context);
      const read_catalog: CatalogReader = async (request) => {
        const state = await home_sign_in.check();
        if (state === 'signed_out')
          return answer({ identity: identity('unauthenticated'), diagnoses: [agent.needed] });
        if (state === 'unknown')
          return answer({
            identity: identity(
              'unknown',
              null,
              `The home did not answer for its ${agent.name} yet.`,
            ),
          });
        const read = await agent.read_catalog(request);
        // The agent can refuse a secret before the home knows it.
        return read.identity?.status === 'unauthenticated'
          ? read
          : {
              ...read,
              identity: identity('authenticated', null, `With the ${agent.name} of the home.`),
            };
      };
      return probe_card(
        { driver_kind: agent.driver_kind, manifest, read_identity: null, read_catalog },
        context,
      );
    },
  };
}
