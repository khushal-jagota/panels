import { probe_card } from '../../../conversation/snapshot/probe.ts';
import type { CodexLoginStanding, CodexModelCatalogSource } from './contracts.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import type { DriverStatus } from '../../core/status.ts';
import { codex_driver } from '../driver.ts';
import type { AnyAgentDriver } from '../../core/driver.ts';
import { with_home_sign_in } from '../../core/home_sign_in.ts';
import { HOME_SIGN_IN_NEEDED } from './home_sign_in.ts';
import { codex_catalog_reader, read_codex_identity } from './status_readers.ts';

export function create_codex_status(
  sources: {
    readonly catalog: CodexModelCatalogSource | null;
    readonly read_login_standing: (() => CodexLoginStanding | null) | null;
    readonly home_sign_in?: () => HomeSignInOnMachine | undefined;
  },
  { driver_kind, manifest }: Pick<AnyAgentDriver, 'driver_kind' | 'manifest'> = codex_driver,
): DriverStatus {
  const read_catalog = codex_catalog_reader(sources.catalog);
  const standing = () => sources.read_login_standing?.() ?? null;
  const status: DriverStatus = {
    version_detects_upgrade: true,
    freshness_key(now) {
      const current = standing();
      return current === null ? null : JSON.stringify(current.everything_a_card_reads({ now }));
    },
    probe(context) {
      const login = standing();
      return probe_card(
        {
          driver_kind,
          manifest,
          read_identity: (outcome) => read_codex_identity(outcome, login, context.now),
          read_catalog,
        },
        context,
      );
    },
  };
  return with_home_sign_in(status, {
    driver_kind,
    manifest,
    read_catalog,
    name: 'ChatGPT sign-in',
    needed: HOME_SIGN_IN_NEEDED,
    home_sign_in: () => sources.home_sign_in?.(),
  });
}
