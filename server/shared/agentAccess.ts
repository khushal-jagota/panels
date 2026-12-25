import type { AccessChoice } from '../agent_access/contracts.ts';

/** Can a person choose between "Ask first" and "Full access" for this program? */
export const has_a_choice = ({ choice }: { readonly choice: AccessChoice }): boolean =>
  choice === 'ask' || choice === 'skip';
