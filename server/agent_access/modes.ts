/** What each driver declares about its modes. No other part knows what a mode means. */
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { AgentMode, DriverAccess } from './contracts.ts';

const WITHOUT_MODES: DriverAccess = {
  modes: { detail: 'It uses its own settings.', acts: 'asks' },
};
export const declared_access = (program: string): DriverAccess =>
  built_in_driver_of(program)?.manifest.access ?? WITHOUT_MODES;

const is_list = (modes: DriverAccess['modes']): modes is readonly AgentMode[] =>
  Array.isArray(modes);
/** Empty: the program has no modes. */
export function modes_of(program: string): readonly AgentMode[] {
  const { modes } = declared_access(program);
  return is_list(modes) ? modes : [];
}
/** Undefined: a mode that this version does not know. It counts as one that asks. */
export function find_mode(
  program: string,
  chosen: string | undefined,
): (Pick<AgentMode, 'detail' | 'acts'> & { readonly id?: string }) | undefined {
  const { modes, starts_with } = declared_access(program);
  return is_list(modes) ? modes.find(({ id }) => id === (chosen ?? starts_with)) : modes;
}
