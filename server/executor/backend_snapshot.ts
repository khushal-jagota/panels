import { parse_backend_instance_id, type BackendInstanceId } from '../drivers/core/identity.ts';
import type { BackendSnapshot } from '../conversation/snapshot/contracts.ts';
import { decode_json } from './protocol.ts';
import { ExecutorValidationError } from './protocol_errors.ts';
import type { WireTypes } from './wire.generated.ts';

export function snapshot_for_wire(snapshot: BackendSnapshot): WireTypes['BackendSnapshot'] {
  let text: string;
  try {
    text = JSON.stringify(snapshot);
  } catch (error) {
    throw new ExecutorValidationError(
      `Backend snapshot is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return decode_json(text, 'BackendSnapshot');
}

export function empty_machine_snapshot(
  backend_key: BackendInstanceId,
  diagnosis = 'No model list has been read from the machine yet.',
): BackendSnapshot {
  return {
    backend_key,
    installed: false,
    executable_path: null,
    version: null,
    identity: null,
    available_models: [],
    reasoning_effort_options: [],
    default_model_id: null,
    default_reasoning_effort: null,
    update_advisory: null,
    diagnoses: [diagnosis],
    models_complete: false,
  };
}

export function decode_machine_snapshot(body: string): BackendSnapshot {
  const value = decode_json(body, 'BackendSnapshot');
  return {
    ...value,
    backend_key: parse_backend_instance_id(value.backend_key),
    identity:
      value.identity === null
        ? null
        : {
            ...value.identity,
            account_label: value.identity.account_label ?? null,
            detail: value.identity.detail ?? null,
            login_command: value.identity.login_command ?? null,
          },
    available_models: value.available_models.map((model) => ({
      ...model,
      display_name: model.display_name ?? null,
      detail: model.detail ?? null,
      reasoning_effort_options: model.reasoning_effort_options ?? null,
      selected_variant: model.selected_variant ?? null,
      version: model.version ?? [],
      resolved_model_id: model.resolved_model_id ?? null,
    })),
    models_complete: value.models_complete ?? false,
  };
}
