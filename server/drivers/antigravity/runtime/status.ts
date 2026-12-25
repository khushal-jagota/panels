import { probe_card } from '../../../conversation/snapshot/probe.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import type { DriverStatus } from '../../core/status.ts';
import { antigravity_driver } from '../driver.ts';
import { antigravity_manifest } from '../manifest.ts';
import type { AntigravityCatalogSource } from './contracts.ts';
import { read_antigravity_account_email } from './allowance_usage.ts';
import { antigravity_catalog_reader, home_key_catalog_reader } from './status_readers.ts';

export function create_antigravity_status(sources: {
  readonly catalog: AntigravityCatalogSource | null;
  readonly log_directory: string;
  readonly home_sign_in?: () => HomeSignInOnMachine | undefined;
}): DriverStatus {
  const read_catalog = antigravity_catalog_reader(sources.catalog, () =>
    read_antigravity_account_email(sources.log_directory),
  );
  return {
    version_detects_upgrade: true,
    freshness_key() {
      const home_sign_in = sources.home_sign_in?.();
      if (home_sign_in === undefined) return null;
      // The first card asks the home. A key that moves in that read would throw the card away.
      return home_sign_in.state === 'signed_out' ? 'home:signed_out' : 'home';
    },
    probe(context) {
      const home_sign_in = sources.home_sign_in?.();
      return probe_card(
        {
          driver_kind: antigravity_driver.driver_kind,
          manifest: antigravity_manifest,
          read_identity: null,
          read_catalog:
            home_sign_in === undefined
              ? read_catalog
              : home_key_catalog_reader(home_sign_in, read_catalog),
        },
        context,
      );
    },
  };
}
