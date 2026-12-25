import type {
  BackendIdentity,
  CatalogReader,
  CommandOutcome,
} from '../../../conversation/snapshot/contracts.ts';
import type { CodexLoginStanding, CodexModelCatalogSource } from './contracts.ts';
import { CodexModelCatalogUnavailable } from './contracts.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import { HOME_SIGN_IN_NEEDED } from './home_sign_in.ts';
import { answer, model } from '../../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../../conversation/snapshot/identity.ts';
export function read_codex_identity(
  outcome: CommandOutcome,
  standing: CodexLoginStanding | null,
  now: Date,
): BackendIdentity {
  const reported = outcome.standard_output.trim() || outcome.standard_error.trim();
  const cli_line = reported ? reported.split(/[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)[0] : null;
  if (reported.toLowerCase().includes('not logged in')) return identity('unauthenticated');
  if (outcome.exit_code !== 0) return identity('unknown');
  if (standing === null)
    return reported ? identity('authenticated', null, cli_line) : identity('unknown');
  const stored = standing.stored;
  // Only an email names an account. Two accounts can share the CLI's status line.
  const label = stored.account_label || null;
  if (!stored.present) return identity('unauthenticated');
  if (standing.rejected)
    return identity(
      'unauthenticated',
      label,
      'This saved login was rejected the last time codex used it.',
    );
  if (!stored.readable)
    return identity(
      'unknown',
      label,
      'Regular Staff could not read the saved codex login, so it cannot say more.',
    );
  if (stored.access_token_has_expired({ now }))
    return identity(
      'unknown',
      label,
      'This saved login expired and codex has not refreshed it yet. Regular Staff cannot confirm it works until a turn runs.',
    );
  if (!reported) return identity('unknown', label);
  return identity('authenticated', label, label === null ? cli_line : null);
}
/** The models, and who is signed in, when the home keeps the sign-in. */
export function home_catalog_reader(
  home_sign_in: HomeSignInOnMachine,
  read_catalog: CatalogReader,
): CatalogReader {
  return async (request) => {
    const state = await home_sign_in.check();
    if (state === 'signed_out')
      return answer({
        identity: identity('unauthenticated'),
        diagnoses: [HOME_SIGN_IN_NEEDED],
      });
    if (state === 'unknown')
      return answer({
        identity: identity('unknown', null, 'The home did not answer for its ChatGPT sign-in yet.'),
      });
    return {
      ...(await read_catalog(request)),
      identity: identity('authenticated', null, 'With the ChatGPT sign-in of the home.'),
    };
  };
}
export function codex_catalog_reader(source: CodexModelCatalogSource | null): CatalogReader {
  return async (request) => {
    try {
      if (source === null) throw new CodexModelCatalogUnavailable();
      const catalog = await source(request.executable_path, request.signal);
      return answer({
        complete: catalog.complete,
        models: catalog.models.map((value) =>
          model({
            model_id: value.model_id,
            display_name: value.display_name,
            reasoning_effort_options: value.reasoning_effort_options,
          }),
        ),
        reasoning_effort_options: catalog.reasoning_effort_options,
        default_model_id: catalog.default_model_id,
        default_reasoning_effort: catalog.default_reasoning_effort,
      });
    } catch (error) {
      if (!(error instanceof CodexModelCatalogUnavailable)) throw error;
      return answer({
        diagnoses: [
          'Codex is installed but did not answer when asked what it can run, so no models are listed. Check that `codex app-server` starts from a terminal.',
        ],
      });
    }
  };
}
