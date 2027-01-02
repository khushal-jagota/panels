import type { Line } from '../contracts.ts';

type What = Line['what'];
/** What two lines about the same did, as one line with the first `before` and the last `after`. */
export function joined_what(first: What, last: What): What {
  if (last === 'deleted' || first === last) return last;
  return first === 'made' || first === 'brought_back' ? first : 'changed';
}
