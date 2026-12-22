import { randomUUID } from 'node:crypto';
import {
  BackendPermissionAsk,
  PermissionAskRaised,
} from '../../conversation/backends/contracts.ts';
import { PermissionAskOption } from '../../conversation/events.ts';

// Dangerous mode automatically selects allow_once, even from withheld_options.
// These drivers require an explicit answer for the lifetime of the request.
export function manual_permission(title: string, detail: string | null) {
  const options = [
    new PermissionAskOption({ option_id: 'deny', option_kind: 'reject_once', label: 'Deny once' }),
  ];
  if (detail)
    options.unshift(
      new PermissionAskOption({
        option_id: 'allow',
        option_kind: 'allow_once_manual',
        label: 'Allow once',
      }),
    );
  return new PermissionAskRaised({
    ask: new BackendPermissionAsk({ ask_id: randomUUID(), title, detail, options }),
  });
}
