import type {
  BackendIdentity,
  CatalogReader,
  CommandOutcome,
} from '../../../conversation/snapshot/contracts.ts';
import type { ClaudeModelCatalogSource } from './contracts.ts';
import { ClaudeModelCatalogUnavailable } from './contracts.ts';
import { answer, model } from '../../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../../conversation/snapshot/identity.ts';
import { MACHINE_KEY_LOGIN } from '../../../shared/drivers.ts';
const optional_text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
export function read_claude_identity(
  outcome: CommandOutcome,
  environment: Readonly<NodeJS.ProcessEnv>,
): BackendIdentity {
  let reported: unknown;
  try {
    reported = JSON.parse(outcome.standard_output);
  } catch {
    return identity('unknown');
  }
  if (reported === null || typeof reported !== 'object' || Array.isArray(reported))
    return identity('unknown');
  const value = reported as Record<string, unknown>;
  if (typeof value.loggedIn !== 'boolean') return identity('unknown');
  // Claude ends with code 1 when nobody is signed in.
  // It is asked without the API key of the machine, but a start gets that key.
  if (!value.loggedIn)
    return environment.ANTHROPIC_API_KEY
      ? identity('authenticated', null, MACHINE_KEY_LOGIN)
      : identity('unauthenticated');
  if (outcome.exit_code !== 0) return identity('unknown');
  const subscription = optional_text(value.subscriptionType);
  const method = optional_text(value.authMethod);
  const detail =
    subscription !== null && method !== null
      ? `${subscription} plan via ${method}`
      : subscription || method;
  return identity('authenticated', optional_text(value.email), detail);
}
export function claude_catalog_reader(source: ClaudeModelCatalogSource | null): CatalogReader {
  return async (request) => {
    try {
      if (source === null) throw new ClaudeModelCatalogUnavailable();
      const catalog = await source(request.executable_path, request.signal);
      return answer({
        complete: true,
        models: catalog.models.map((value) =>
          model({
            model_id: value.model_id,
            display_name: value.display_name,
            detail: null,
            resolved_model_id: value.resolved_model_id,
            reasoning_effort_options: value.reasoning_effort_options,
          }),
        ),
        reasoning_effort_options: catalog.reasoning_effort_options,
        default_model_id: catalog.default_model_id,
      });
    } catch (error) {
      if (!(error instanceof ClaudeModelCatalogUnavailable)) throw error;
      return answer({
        diagnoses: [
          'Claude is installed but did not answer when asked what it can run, so no models are listed. Check that `claude` starts from a terminal.',
        ],
      });
    }
  };
}
