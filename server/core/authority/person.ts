import type { ClientIdentity } from '../../client_versions/contracts.ts';
import type { Person } from '../../shared/identity.ts';

/** For data from before there was an id of a person. A request gets its person from `person_at`. */
export const FIRST_PERSON: Person = { kind: 'person', id: 'owner' };

const SCREENS: readonly string[] = ['browser', 'desktop', 'ios'];
/**
 * The person at the screen that sent a request. On a home with no sign-in, each call from its own
 * machine has the rights of the User, so there only the app itself counts as a screen.
 */
export function person_at(signed_in: boolean, client: ClientIdentity | null): Person | null {
  const at_screen = client === null ? signed_in : SCREENS.includes(client.kind);
  return at_screen ? FIRST_PERSON : null;
}
