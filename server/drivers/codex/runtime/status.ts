import { probe_card } from '../../../conversation/snapshot/probe.ts';
import type { CodexLoginStanding, CodexModelCatalogSource } from './contracts.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import type { DriverStatus } from '../../core/status.ts';
import { codex_driver } from '../driver.ts';
import { codex_manifest } from '../manifest.ts';
import {
  codex_catalog_reader,
  home_catalog_reader,
  read_codex_identity,
} from './status_readers.ts';

/** The commands of Codex know only its own sign-in, so the card does not use them. */
const HOME_SIGN_IN_MANIFEST = {
  ...codex_manifest,
  status_recipe: { ...codex_manifest.status_recipe, identity_arguments: null, login_command: null },
};
export function create_codex_status(sources: {
  readonly catalog: CodexModelCatalogSource | null;
  readonly read_login_standing: (() => CodexLoginStanding | null) | null;
  readonly home_sign_in?: () => HomeSignInOnMachine | undefined;
}): DriverStatus {
  const read_catalog = codex_catalog_reader(sources.catalog);
  const standing = () => sources.read_login_standing?.() ?? null;
  return {
    version_detects_upgrade: true,
    freshness_key(now) {
      const home_sign_in = sources.home_sign_in?.();
      // The first card asks the home. A key that moves in that read would throw the card away.
      if (home_sign_in !== undefined)
        return home_sign_in.state === 'signed_out' ? 'home:signed_out' : 'home';
      const current = standing();
      return current === null ? null : JSON.stringify(current.everything_a_card_reads({ now }));
    },
    probe(context) {
      const home_sign_in = sources.home_sign_in?.();
      if (home_sign_in !== undefined)
        return probe_card(
          {
            driver_kind: codex_driver.driver_kind,
            manifest: HOME_SIGN_IN_MANIFEST,
            read_identity: null,
            read_catalog: home_catalog_reader(home_sign_in, read_catalog),
          },
          context,
        );
      const login = standing();
      return probe_card(
        {
          driver_kind: codex_driver.driver_kind,
          manifest: codex_manifest,
          read_identity: (outcome) => read_codex_identity(outcome, login, context.now),
          read_catalog,
        },
        context,
      );
    },
  };
}
