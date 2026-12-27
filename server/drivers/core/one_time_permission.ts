import { randomUUID } from 'node:crypto';
import {
  BackendPermissionAsk,
  PermissionAskRaised,
} from '../../conversation/backends/contracts.ts';
import { PermissionAskOption } from '../../conversation/events.ts';

/**
 * An ask with a yes for one time. A person can give it only if the ask says what it is for. Without
 * that, the yes is held back, and only Dangerous mode can give it.
 */
export function one_time_permission(title: string, detail: string | null, has_yes = true) {
  const yes = has_yes
    ? [
        new PermissionAskOption({
          option_id: 'allow',
          option_kind: 'allow_once',
          label: 'Allow once',
        }),
      ]
    : [];
  const no = new PermissionAskOption({
    option_id: 'deny',
    option_kind: 'reject_once',
    label: 'Deny once',
  });
  return new PermissionAskRaised({
    ask: new BackendPermissionAsk({
      ask_id: randomUUID(),
      title,
      detail,
      options: detail ? [...yes, no] : [no],
      withheld_options: detail ? [] : yes,
    }),
  });
}
