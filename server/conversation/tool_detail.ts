import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';

export function readable_tool_call_detail(
  detail: string | null,
  options: {
    backend_key: BackendInstanceId | null;
  },
): string | null {
  if (detail === null || options.backend_key === null) return detail;
  const hook = built_in_driver_of(options.backend_key)?.readable_tool_call_detail;
  // Null is an answer, so no `??`.
  return hook === undefined ? detail : hook(detail);
}

// Stop at the preview boundary instead of allocating an array of the entire expanded result.
export function tool_preview(detail: string, limit: number): string {
  if (detail.length <= limit) return detail;
  let end = 0;
  for (let n = 0; n < limit && end < detail.length; n++)
    end += detail.codePointAt(end)! > 0xffff ? 2 : 1;
  return detail.slice(0, end);
}
