import type { ClientIdentity } from '../client_versions/contracts.ts';
import type { Principal } from '../shared/identity.ts';

interface Decided {
  receipt: { transition: { ceiling_holder: Principal } | null } | null;
}

/**
 * The iPhone app cannot read a receipt whose next Reviewer is an agent, and never uses that name.
 * Remove this file when MINIMUM_SUPPORTED_BUILD reaches a build that knows agent Reviewers.
 */
export function readable_decision<Result extends Decided>(
  client: ClientIdentity | null,
  result: Result,
): Result {
  const transition = result.receipt?.transition;
  if (client?.kind !== 'ios' || transition?.ceiling_holder.kind !== 'agent') return result;
  return {
    ...result,
    receipt: {
      ...result.receipt,
      transition: { ...transition, ceiling_holder: { kind: 'owner', id: 'owner' } },
    },
  };
}
