/** Admit a machine provider update result before the server returns it. */
import { HttpError } from '../../core/http/errors.ts';
import { is_record } from '../../core/records.ts';
import type { BackendUpdateResult } from './contracts.ts';
export function decode_machine_update(value: unknown): BackendUpdateResult {
  if (
    !is_record(value) ||
    !['succeeded', 'unchanged', 'failed', 'queued', 'cancelled'].includes(String(value.outcome)) ||
    typeof value.detail !== 'string' ||
    typeof value.output_tail !== 'string'
  )
    throw new HttpError(502, 'The machine returned an invalid provider update result.');
  if (value.outcome === 'queued') {
    if (
      typeof value.update_id !== 'string' ||
      !value.update_id ||
      typeof value.workers !== 'number' ||
      !Number.isSafeInteger(value.workers) ||
      value.workers < 0
    )
      throw new HttpError(502, 'The machine returned an invalid update queue.');
    return {
      outcome: 'queued',
      update_id: value.update_id,
      workers: value.workers,
      detail: value.detail,
      output_tail: '',
    };
  }
  return {
    outcome: value.outcome as BackendUpdateResult['outcome'],
    detail: value.detail,
    output_tail: value.output_tail,
  };
}
