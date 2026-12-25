import { is_record } from '../../../core/records.ts';
import { BoxRefusal } from '../contracts.ts';

/** Fly puts the code and the words of a refusal in different places. */
export function said_by_fly(body: unknown): { code: string | null; message: string | null } {
  const outer = is_record(body) ? body : {};
  const inner = is_record(outer.error) ? outer.error : {};
  const text = (...values: unknown[]): string | null =>
    values.find((value): value is string => typeof value === 'string' && value !== '') ?? null;
  const error = text(outer.error);
  return {
    code: text(inner.code, outer.code, error !== null && /^[a-z0-9_]+$/.test(error) ? error : null),
    message: text(inner.message, outer.detail, outer.message, error),
  };
}

export function refusal(status: number, body: unknown, retry_after: string | null): BoxRefusal {
  const { code, message } = said_by_fly(body);
  const seconds = retry_after !== null && /^\d+$/.test(retry_after) ? Number(retry_after) : null;
  if (status === 401)
    return new BoxRefusal('login_ended', 'The Fly sign-in ended. Sign in to Fly again.');
  // Fly answers 402 for both, and only the code tells them apart.
  if (code === 'free_plan_limit')
    return new BoxRefusal(
      'plan_full',
      'Your Fly plan is full. Delete a cloud computer, or choose a larger plan at Fly.',
    );
  if (code === 'org_limit_exceeded')
    return new BoxRefusal(
      'plan_full',
      'Your Fly plan does not let more cloud computers run at the same time. Wait until one sleeps, or choose a larger plan at Fly.',
      seconds,
    );
  if (code === 'sprite_spend_limit_reached')
    return new BoxRefusal(
      'payment',
      'This cloud computer reached its spend limit at Fly. Raise the limit at Fly.',
    );
  if (status === 402)
    return new BoxRefusal(
      'payment',
      `Fly needs a payment before it goes on. Look at the billing page at Fly.${message ? ` Fly says: ${message}` : ''}`,
    );
  if (code === 'compute_provider_not_enabled') return needs_sprites_2();
  if (status === 429 || status >= 500 || code === 'name_being_deleted')
    return new BoxRefusal('busy', 'Fly is busy. Regular Staff can try again.', seconds);
  return new BoxRefusal('other', `Fly refused this: ${message ?? `status ${status}`}`);
}
export const needs_sprites_2 = (): BoxRefusal =>
  new BoxRefusal(
    'other',
    'Your Fly organization still uses Sprites 1. Turn on Sprites 2 in its settings at Fly.',
  );
export const box_is_gone = (): BoxRefusal =>
  new BoxRefusal('gone', 'This cloud computer does not exist at Fly any more.');
export const no_answer = (cause: unknown): BoxRefusal =>
  new BoxRefusal('busy', 'Fly did not answer. Regular Staff can try again.', null, { cause });
