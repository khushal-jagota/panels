/** Model choices come from the selected CLI's startup handshake, without a prompt. */
import { claude_models } from '../models.ts';
import { is_record as object } from '../../../core/records.ts';
import type { OwnedOneShotChildren } from '../../../lifecycle/contracts.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { run_claude_probe_session } from './probe_session.ts';
import type { ClaudeProbeSessionOptions } from './probe_session.ts';

export const MODEL_CATALOG_TIMEOUT_SECONDS = 30;
export class ClaudeModelCatalogUnavailable extends Error {}
export interface ClaudeModel {
  readonly model_id: string;
  readonly display_name: string;
  readonly resolved_model_id: string;
  readonly reasoning_effort_options: readonly string[];
}
export interface ClaudeModelCatalog {
  readonly models: readonly ClaudeModel[];
  readonly reasoning_effort_options: readonly string[];
  readonly default_model_id: string | null;
}

export function claude_model_catalog_from_init(info: unknown): ClaudeModelCatalog {
  if (!object(info) || !Array.isArray(info.models)) {
    throw new ClaudeModelCatalogUnavailable(
      "this claude's startup handshake does not report models",
    );
  }
  const models: ClaudeModel[] = [];
  const alias_targets = new Set<string>();
  const efforts_in_listed_order: string[] = [];
  let default_resolves_to: string | null = null;
  for (const entry of info.models) {
    if (!object(entry)) continue;
    const value = entry.value;
    const resolved = entry.resolvedModel;
    if (typeof value !== 'string' || typeof resolved !== 'string') continue;
    if (value === 'default') {
      default_resolves_to = resolved;
      continue;
    }
    if (claude_models.variant(resolved) === value) alias_targets.add(resolved);
    const raw_efforts = entry.supportedEffortLevels;
    const efforts = Array.isArray(raw_efforts)
      ? raw_efforts.filter((effort): effort is string => typeof effort === 'string')
      : [];
    for (const effort of efforts) {
      if (!efforts_in_listed_order.includes(effort)) efforts_in_listed_order.push(effort);
    }
    if (models.some((model) => model.model_id === resolved)) continue;
    models.push({
      model_id: resolved,
      display_name:
        typeof entry.displayName === 'string' && entry.displayName
          ? entry.displayName
          : (claude_models.readable_name(resolved) ?? resolved),
      resolved_model_id: resolved,
      reasoning_effort_options: efforts,
    });
  }
  if (models.length === 0)
    throw new ClaudeModelCatalogUnavailable("claude's startup handshake named no models");
  // The CLI can list an old release first and even report it as the account default.
  // Choose the same family target for the picker, model checks and a fresh launch.
  models.sort(
    (a, b) => Number(alias_targets.has(b.model_id)) - Number(alias_targets.has(a.model_id)),
  );
  const default_model_id =
    default_resolves_to === null
      ? null
      : (claude_models.offered_model(
          claude_models.launch_model(default_resolves_to),
          models.map((model) => model.model_id),
        ) ?? null);
  return { models, reasoning_effort_options: efforts_in_listed_order, default_model_id };
}

export async function probe_claude_model_catalog(
  claude_executable: string,
  children: OwnedOneShotChildren = new OneShotChildren(),
  options: ClaudeProbeSessionOptions = {},
): Promise<ClaudeModelCatalog> {
  const info = await run_claude_probe_session(claude_executable, children, options, {
    timeout_seconds: MODEL_CATALOG_TIMEOUT_SECONDS,
    timed_out_message: 'claude did not finish its startup handshake in time',
    unavailable: ClaudeModelCatalogUnavailable,
    read: (cli): Promise<unknown> => cli.initializationResult(),
  });
  // Startup failures are wrapped by the session. Catalog transformation errors keep their own type.
  return claude_model_catalog_from_init(info);
}
