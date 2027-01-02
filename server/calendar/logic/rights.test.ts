/** What a person can do with an event, from the facts of it. */
import { expect, test } from 'vitest';
import { google } from '../services/google/index.ts';
import { outlook } from '../services/outlook/index.ts';
import { rights_of } from './rights.ts';

const person = (name: string, me: boolean) => ({
  ...{ name, contact_address: `${name}@harbour.example`, me },
});
const rights_as_guest = ({ name, cannot }: typeof google) =>
  rights_of({
    ...{ service: name, cannot, access: 'own', cancelled: false, kind: { is: 'normal' } },
    organizer: person('mara', false),
    guests: [{ ...person('you', true), answer: 'waiting', optional: false, room: false }],
    guests_can: { change: true, invite: true, see_guests: true },
  });

// Risk: a guest in Outlook gets a button that Outlook refuses. Gap: the sample has the same rule
// written a second time, so the two can be wrong together.
test('a guest in Outlook can only answer, and hears why', () => {
  const { answer, ...others } = rights_as_guest(outlook);
  expect(answer).toEqual({ is: 'allowed' });
  for (const one of Object.values(others))
    expect(one).toEqual({ is: 'not_allowed', why: expect.stringMatching(/\w/) });
  const why = 'In Outlook a guest can only answer';
  expect([others.change_own_fields, others.delete]).toMatchObject([{ why }, { why }]);
  const { change_own_fields, delete: takes_away } = rights_as_guest(google);
  expect([change_own_fields.is, takes_away.is]).toEqual(['allowed', 'allowed']);
});
