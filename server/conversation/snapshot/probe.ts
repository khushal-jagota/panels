import {
  model_read_facts,
  type BackendIdentity,
  pending_advisory,
  cancelled_catalog,
  type CatalogAnswer,
  type CatalogReader,
  type CommandOutcome,
} from './contracts.ts';
import type { DriverManifest } from '../../drivers/core/manifest.ts';
import type { BackendSnapshotDraft, StatusProbeContext } from '../../drivers/core/status.ts';
import { ModelCatalogCleanupFailed, ModelProbeUnavailable } from '../backends/catalog_cleanup.ts';
import { answer } from './catalogs/readers.ts';
import { identity as login } from './identity.ts';
import { parse_version } from './logic/versions.ts';
import { update_advisory } from './advisory.ts';
import { VERSION_PROBE_TIMEOUT_SECONDS, IDENTITY_PROBE_TIMEOUT_SECONDS } from './configuration.ts';
import { cli_version_recorder } from '../backends/cli_compatibility.ts';

export interface CardProbeParts {
  readonly driver_kind: string;
  readonly manifest: DriverManifest;
  readonly read_identity: ((outcome: CommandOutcome) => BackendIdentity) | null;
  readonly read_catalog: CatalogReader;
}
export async function probe_card(
  parts: CardProbeParts,
  context: StatusProbeContext,
): Promise<BackendSnapshotDraft> {
  const { environment } = context;
  const recipe = parts.manifest.status_recipe;
  const executable_path = environment.executable_path(parts.manifest.executable.name);
  if (executable_path === null)
    return {
      installed: false,
      executable_path: null,
      version: null,
      identity: null,
      available_models: [],
      reasoning_effort_options: [],
      default_model_id: null,
      default_reasoning_effort: null,
      update_advisory: null,
      diagnoses: [recipe.missing_binary_diagnosis],
      models_complete: false,
    };
  const diagnoses: string[] = [];
  // The same read keeps the feature-floor verdict that later launches use without a spawn.
  const record_cli_version = await cli_version_recorder(parts.driver_kind, executable_path);
  // The account command and the version command do not depend on each other.
  const limit = (seconds: number) =>
    context.deadline_ms === undefined
      ? seconds
      : Math.min(seconds, Math.max(0.1, (context.deadline_ms - performance.now()) / 3000));
  const read_version = async () => {
    const outcome = await environment.run([executable_path, '--version'], {
      timeout_seconds: limit(VERSION_PROBE_TIMEOUT_SECONDS),
      home: parts.manifest.home,
    });
    record_cli_version(outcome.standard_output, outcome.exit_code);
    return parse_version(outcome.standard_output + outcome.standard_error);
  };
  const read_login = async () => {
    if (!recipe.identity_arguments || !parts.read_identity) return null;
    const result = await environment.run([executable_path, ...recipe.identity_arguments], {
      timeout_seconds: limit(IDENTITY_PROBE_TIMEOUT_SECONDS),
      home: parts.manifest.home,
    });
    return { ...parts.read_identity(result), login_command: recipe.login_command };
  };
  const [version, direct] = await Promise.all([
    read_version().catch(() => null),
    read_login().catch(() => login('unknown')),
  ]);
  context.signal?.throwIfAborted();
  if (version === null)
    diagnoses.push(
      `\`${recipe.executable_name} --version\` did not report a version, so Regular Staff cannot tell which one is installed.`,
    );
  let updates: Pick<BackendSnapshotDraft, 'update_advisory' | 'advisory_failed'> | undefined;
  let registry_failed = false;
  const checking = context.discover_update_advisory
    ? update_advisory(
        recipe,
        executable_path,
        version,
        environment,
        parts.manifest.account_install,
        () => {
          registry_failed = true;
        },
      ).then(
        (value) =>
          (updates = {
            update_advisory: value,
            ...(registry_failed ? { advisory_failed: true } : {}),
          }),
        () => (updates = { update_advisory: null, advisory_failed: true }),
      )
    : undefined;
  let catalog: CatalogAnswer;
  try {
    catalog = await parts.read_catalog({
      environment,
      executable_path,
      version,
      refresh: context.refresh,
      signal: context.signal,
      deadline_ms: context.deadline_ms,
    });
  } catch (error) {
    context.signal?.throwIfAborted();
    if (error instanceof ModelCatalogCleanupFailed || error instanceof ModelProbeUnavailable)
      throw error;
    catalog = answer({
      diagnoses: ['The agent did not answer in time, or its model list could not be read.'],
    });
  }
  const identity =
    direct ?? (catalog.identity && { ...catalog.identity, login_command: recipe.login_command });
  if (identity?.status === 'unauthenticated')
    diagnoses.push(
      `\`${recipe.executable_name}\` is not signed in.` +
        (recipe.login_command ? ` Run \`${recipe.login_command}\` in a terminal.` : ''),
    );
  if (identity?.status === 'unknown' && (direct || identity.detail || !catalog.models.length))
    diagnoses.push(
      identity.detail ||
        `Regular Staff could not read who \`${recipe.executable_name}\` is signed in as.`,
    );
  diagnoses.push(...catalog.diagnoses);
  if (checking && (context.deadline_ms === undefined || !catalog.models.length)) await checking;
  const empty = !catalog.models.length && !catalog.model_read && !catalog.cancelled;
  if (empty && !catalog.diagnoses.length && identity?.status !== 'unauthenticated')
    diagnoses.push('The agent did not answer in time, or its model list could not be read.');
  return {
    installed: true,
    executable_path,
    version,
    identity,
    ...(catalog.cancelled ? { [cancelled_catalog]: true } : {}),
    ...(version === null ? { version_failed: true } : {}),
    ...((identity?.status === 'unknown' && !identity.detail) ||
    (empty && !identity && parts.manifest.sign_in)
      ? { login_failed: true }
      : {}),
    ...(empty ? { models_failed: true } : {}),
    ...(updates ?? { update_advisory: null }),
    ...(checking && !updates ? { advisory_pending: true, [pending_advisory]: checking } : {}),
    diagnoses,
    ...catalog_models(catalog),
    ...(empty ? { models_complete: false } : {}),
  };
}
/** The model part of a card. */
export function catalog_models(catalog: CatalogAnswer) {
  const facts = catalog[model_read_facts];
  return {
    available_models: catalog.models.map((model) => ({
      ...model,
      resolved_model_id: model.resolved_model_id || model.model_id,
    })),
    reasoning_effort_options: catalog.reasoning_effort_options,
    default_model_id: catalog.default_model_id,
    default_reasoning_effort: catalog.default_reasoning_effort,
    models_complete: catalog.complete,
    ...(catalog.model_read ? { model_read: catalog.model_read } : {}),
    ...(facts ? { [model_read_facts]: facts } : {}),
  };
}
