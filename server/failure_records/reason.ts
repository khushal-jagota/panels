import { redacted_failure_text } from '../conversation/logic/backend_events.ts';
import { FAILURE_REASON_LIMIT } from './configuration.ts';

/** Use only selected reasons. Redact before either disk or transport. */
export function safe_reason(reason: string): string {
  const clean = redacted_failure_text(reason)
    .replace(/(?:\/(?:home|Users|var\/root)\/|\/root(?:\/|$)|~\/)[^\r\n]*/giu, '[home]')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
  return Array.from(clean).slice(0, FAILURE_REASON_LIMIT).join('').trim();
}
