import { is_record } from '../../../../core/records.ts';
import type { ReplayWireRules } from '../transcript.ts';

function request_id(frame: unknown): string | number | null {
  if (!is_record(frame) || typeof frame.method !== 'string') return null;
  return typeof frame.id === 'string' || typeof frame.id === 'number' ? frame.id : null;
}
export const JSON_RPC_WIRE: ReplayWireRules = {
  launch_placeholders: () => ({}),
  request_method: (frame) =>
    request_id(frame) === null ? null : ((frame as { method: string }).method ?? null),
  background_reply: (request, reply) => ({
    ...(reply as Record<string, unknown>),
    id: request_id(request),
  }),
  generated_values: (frame) => {
    const id = request_id(frame);
    return id === null ? [] : [id];
  },
};
