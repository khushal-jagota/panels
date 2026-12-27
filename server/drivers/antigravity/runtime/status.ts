import { probe_card } from '../../../conversation/snapshot/probe.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import { with_home_sign_in } from '../../core/home_sign_in.ts';
import type { DriverStatus } from '../../core/status.ts';
import { antigravity_driver } from '../driver.ts';
import { antigravity_manifest } from '../manifest.ts';
import type { AntigravityCatalogSource } from './contracts.ts';
import { read_antigravity_account_email } from './allowance_usage.ts';
import { GEMINI_KEY_NEEDED } from './home_sign_in.ts';
import { antigravity_catalog_reader } from './status_readers.ts';

export function create_antigravity_status(sources: {
  readonly catalog: AntigravityCatalogSource | null;
  readonly log_directory: string;
  readonly home_sign_in?: () => HomeSignInOnMachine | undefined;
}): DriverStatus {
  const read_catalog = antigravity_catalog_reader(sources.catalog, () =>
    read_antigravity_account_email(sources.log_directory),
  );
  const status: DriverStatus = {
    version_detects_upgrade: true,
    probe: (context) =>
      probe_card(
        {
          driver_kind: antigravity_driver.driver_kind,
          manifest: antigravity_manifest,
          read_identity: null,
          read_catalog,
        },
        context,
      ),
  };
  return with_home_sign_in(status, {
    driver_kind: antigravity_driver.driver_kind,
    manifest: antigravity_manifest,
    read_catalog,
    name: 'Gemini key',
    needed: GEMINI_KEY_NEEDED,
    home_sign_in: () => sources.home_sign_in?.(),
  });
}
