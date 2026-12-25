import type { CatalogReader } from '../../../conversation/snapshot/contracts.ts';
import { answer } from '../../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../../conversation/snapshot/identity.ts';
import { BackendCliIncompatible } from '../../../conversation/backends/cli_compatibility.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import { GEMINI_KEY_NEEDED } from './home_sign_in.ts';
import type { AntigravityCatalogSource } from './contracts.ts';

/** agy lists its models before Google sees the key, so the home says if the key is good. */
export function home_key_catalog_reader(
  home_sign_in: HomeSignInOnMachine,
  read_catalog: CatalogReader,
): CatalogReader {
  return async (request) => {
    const state = await home_sign_in.check();
    if (state === 'signed_out')
      return answer({ identity: identity('unauthenticated'), diagnoses: [GEMINI_KEY_NEEDED] });
    if (state === 'unknown')
      return answer({
        identity: identity('unknown', null, 'The home did not answer for its Gemini key yet.'),
      });
    return {
      ...(await read_catalog(request)),
      identity: identity(
        'authenticated',
        null,
        'With the Gemini key of the home. You pay for use.',
      ),
    };
  };
}
export function antigravity_catalog_reader(
  source: AntigravityCatalogSource | null,
  read_account_email: () => string | null,
): CatalogReader {
  return async (request) => {
    let read;
    try {
      if (source === null) throw new Error('this instance reads no catalog');
      read = await source(request.executable_path, request.signal, request.deadline_ms);
    } catch (error) {
      return answer({
        identity: identity('unknown'),
        diagnoses: [
          error instanceof BackendCliIncompatible
            ? error.message
            : 'Antigravity is installed but did not answer when asked what it can run, so no models are listed. Check that `agy acp` starts from a terminal.',
        ],
      });
    }
    // agy has no identity command: a session opening is the sign-in answer.
    if (!read.signed_in) return answer({ identity: identity('unauthenticated') });
    // agy's ACP log names the account, so Usage can merge it with the same account elsewhere.
    return { ...read.models, identity: identity('authenticated', read_account_email()) };
  };
}
