/** Model choices come from the selected CLI's startup handshake, without a prompt. */
import { CARD_READ_LIMIT_SECONDS } from '../../../conversation/snapshot/configuration.ts';
import { model_name } from '../../../conversation/logic/model_name.ts';
import { is_record as object } from '../../../core/records.ts';
import type { OwnedOneShotChildren } from '../../../lifecycle/contracts.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { run_claude_probe_session } from './probe_session.ts';
import type { ClaudeProbeSessionOptions } from './probe_session.ts';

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
  const catalog = session_models(info.models);
  if (!catalog.models.length)
    throw new ClaudeModelCatalogUnavailable("claude's startup handshake named no models");
  return catalog;
}

/** Read the already open session. A missing menu must not break a conversation. */
export function session_models(entries: readonly unknown[]): ClaudeModelCatalog {
  const models: ClaudeModel[] = [];
  const efforts = new Set<string>();
  let default_model_id: string | null = null;
  for (const entry of entries) {
    if (!object(entry) || typeof entry.value !== 'string') continue;
    const value = entry.value.trim();
    if (!value) continue;
    const target = typeof entry.resolvedModel === 'string' ? entry.resolvedModel.trim() : '';
    if (value === 'default') {
      default_model_id = target || null;
      continue;
    }
    const resolved = target || value;
    const levels = Array.isArray(entry.supportedEffortLevels)
      ? entry.supportedEffortLevels.filter((level): level is string => typeof level === 'string')
      : [];
    for (const level of levels) efforts.add(level);
    // Several releases can have the same short label. Claude includes the
    // versioned title before the separator in its own description.
    const short = typeof entry.displayName === 'string' ? entry.displayName.trim() : '';
    const title =
      typeof entry.description === 'string' ? entry.description.split(' · ')[0]!.trim() : '';
    const name =
      short && title.startsWith(short + ' ') && /^[0-9]/.test(title.slice(short.length + 1))
        ? title
        : model_name(resolved, short);
    const context = value.match(/\[([^\]]+)\]$/)?.[1]?.toUpperCase();
    models.push({
      model_id: value,
      display_name:
        context && !name.toUpperCase().includes(context) ? name + ' (' + context + ')' : name,
      resolved_model_id: resolved,
      reasoning_effort_options: levels,
    });
  }
  return { models, reasoning_effort_options: [...efforts], default_model_id };
}

export async function probe_claude_model_catalog(
  claude_executable: string,
  children: OwnedOneShotChildren = new OneShotChildren(),
  options: ClaudeProbeSessionOptions = {},
): Promise<ClaudeModelCatalog> {
  const info = await run_claude_probe_session(claude_executable, children, options, {
    timeout_seconds: CARD_READ_LIMIT_SECONDS,
    timed_out_message: 'claude did not finish its startup handshake in time',
    unavailable: ClaudeModelCatalogUnavailable,
    read: (cli): Promise<unknown> => cli.initializationResult(),
  });
  // Startup failures are wrapped by the session. Catalog transformation errors keep their own type.
  return claude_model_catalog_from_init(info);
}
