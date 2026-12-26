import type { PermissionAskOption } from '../events.ts';

/**
 * The yes of Dangerous mode ends with Dangerous mode, so it takes only a choice that counts once. A
 * lasting choice stays in the program, and a plan bypass changes its mode. Without a choice for once,
 * the ask waits for a person.
 */
export const dangerous_mode_option_id = (ask: {
  readonly options: readonly PermissionAskOption[];
  readonly withheld_options: readonly PermissionAskOption[];
}): string | null =>
  [...ask.options, ...ask.withheld_options].find(({ option_kind }) => option_kind === 'allow_once')
    ?.option_id ?? null;
