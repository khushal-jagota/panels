import { fromStore } from 'svelte/store';
import { leavingManagers } from '../managers/archive.svelte';
import { decisions, identityOf, waitingDecisions } from './decision';
import type { ReviewOutbox } from './queue';
import { readMarks } from './readMarks.svelte';
import { reviewSkips } from './skipStore.svelte';

const accepted = fromStore(decisions.accepted);
const waiting = fromStore(waitingDecisions);

/** What this device did that the queue of the server can still miss. */
export function reviewOutbox(scope: string | null): ReviewOutbox {
  return {
    decisions: new Set([...accepted.current, ...waiting.current.map(identityOf)]),
    reads: readMarks.unseen(scope),
    skips: reviewSkips.unseen(scope),
    archiving: leavingManagers,
  };
}
