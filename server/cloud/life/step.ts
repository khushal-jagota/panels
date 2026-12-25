/** The next step of one cloud computer. Nothing is remembered between two steps except these facts. */
import type { CloudProblem } from '../../shared/cloud.ts';

export interface CloudFacts {
  readonly removed: boolean;
  /** An open Ticket, or a Manager that nobody deleted. */
  readonly has_owner: boolean;
  /** Its machine code had a lease at least once. */
  readonly joined: boolean;
  /** An account for cloud computers is ready. */
  readonly ready: boolean;
  readonly waits: boolean;
  readonly problem: CloudProblem['kind'] | null;
  readonly link: 'closed' | 'open' | 'ends_soon';
  readonly present: boolean;
  readonly asleep: boolean;
  readonly can_sleep: boolean;
}
export type CloudStep =
  'delete_box' | 'forget_lost' | 'remove' | 'set_up' | 'open_link' | 'let_sleep';

export function next_step(facts: CloudFacts): CloudStep | null {
  if (facts.removed) return 'delete_box';
  // The person decides about lost work, and nothing is left to decide without an owner.
  if (facts.problem === 'lost') return facts.has_owner ? null : 'forget_lost';
  if (!facts.joined) {
    if (!facts.has_owner && !facts.waits) return 'remove';
    return facts.waits && facts.ready && facts.problem !== 'setup_failed' ? 'set_up' : null;
  }
  const leaves = !facts.has_owner && facts.problem !== 'work_not_pushed';
  if (facts.link === 'closed')
    // Without a mark of sleep, it can still work or hold a result that the home does not have.
    return facts.waits || leaves || !facts.asleep ? 'open_link' : null;
  if (facts.link === 'ends_soon') return 'open_link';
  if (!facts.present || !facts.can_sleep || facts.waits) return null;
  return leaves ? 'remove' : 'let_sleep';
}
