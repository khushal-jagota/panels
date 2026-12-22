import { probe_card } from '../../../conversation/snapshot/probe.ts';
import type { DriverStatus } from '../../core/status.ts';
import { antigravity_driver } from '../driver.ts';
import { antigravity_manifest } from '../manifest.ts';
import type { AntigravityCatalogSource } from './contracts.ts';
import { read_antigravity_account_email } from './allowance_usage.ts';
import { antigravity_catalog_reader } from './status_readers.ts';

export function create_antigravity_status(sources: {
  readonly catalog: AntigravityCatalogSource | null;
  readonly log_directory: string;
}): DriverStatus {
  const read_catalog = antigravity_catalog_reader(sources.catalog, () =>
    read_antigravity_account_email(sources.log_directory),
  );
  return {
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
}
