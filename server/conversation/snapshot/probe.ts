/** One card probe for every driver: its recipe, executable rule, identity and catalog readers. */
import type { BackendIdentity, CatalogReader, CommandOutcome } from './contracts.ts';
import type { DriverManifest } from '../../drivers/core/manifest.ts';
import type { BackendSnapshotDraft, StatusProbeContext } from '../../drivers/core/status.ts';
import { parse_version } from './logic/versions.ts';
import { update_advisory } from './advisory.ts';
import { CARD_READ_LIMIT_SECONDS } from './configuration.ts';
import { cli_version_recorder } from '../backends/cli_compatibility.ts';

/** What one driver gives the card probe. */
export interface CardProbeParts {
  readonly driver_kind: string;
  /** Its executable rule and status recipe. */
  readonly manifest: DriverManifest;
  /** Reads the answer to the recipe's identity command. Null: no command; the catalog may tell. */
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
  const outcome = await environment.run([executable_path, '--version'], {
    timeout_seconds: CARD_READ_LIMIT_SECONDS,
    home: parts.manifest.home,
  });
  record_cli_version(outcome.standard_output, outcome.exit_code);
  const version = parse_version(outcome.standard_output + outcome.standard_error);
  if (version === null)
    diagnoses.push(
      `\`${recipe.executable_name} --version\` did not report a version, so Regular Staff cannot tell which one is installed.`,
    );
  let identity: BackendIdentity | null = null;
  if (recipe.identity_arguments !== null && parts.read_identity !== null) {
    const answer = await environment.run([executable_path, ...recipe.identity_arguments], {
      timeout_seconds: CARD_READ_LIMIT_SECONDS,
      home: parts.manifest.home,
    });
    identity = { ...parts.read_identity(answer), login_command: recipe.login_command };
  }
  context.signal?.throwIfAborted();
  const catalog = await parts.read_catalog({
    environment,
    executable_path,
    version,
    refresh: context.refresh,
    signal: context.signal,
  });
  if (identity === null && catalog.identity !== null)
    identity = { ...catalog.identity, login_command: recipe.login_command };
  // One wording for every driver, whichever read found the identity.
  if (identity?.status === 'unauthenticated')
    diagnoses.push(
      `\`${recipe.executable_name}\` is not signed in.` +
        (recipe.login_command ? ` Run \`${recipe.login_command}\` in a terminal.` : ''),
    );
  if (identity?.status === 'unknown')
    diagnoses.push(
      identity.detail ||
        `Regular Staff could not read who \`${recipe.executable_name}\` is signed in as.`,
    );
  diagnoses.push(...catalog.diagnoses);
  const advisory = context.discover_update_advisory
    ? await update_advisory(recipe, executable_path, version, environment).catch((error) => {
        // The card's time ended in this last read. The models it already has still count.
        if (context.signal?.aborted) return null;
        throw error;
      })
    : null;
  const models = catalog.models.map((model) => {
    const resolved = model.resolved_model_id || model.model_id;
    return {
      ...model,
      resolved_model_id: resolved,
    };
  });
  return {
    installed: true,
    executable_path,
    version,
    identity,
    available_models: models,
    reasoning_effort_options: catalog.reasoning_effort_options,
    default_model_id: catalog.default_model_id,
    default_reasoning_effort: catalog.default_reasoning_effort,
    update_advisory: advisory,
    diagnoses,
    models_complete: catalog.complete,
  };
}
