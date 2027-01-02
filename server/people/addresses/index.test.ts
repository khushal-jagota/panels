import { expect, test } from 'vitest';
import { is_listed_read } from '../../connections/permissions/logic/built_in_scripts.ts';
import { own_addresses, other_addresses } from './index.ts';

test('only verified Gmail aliases belong to the person and the read excludes other settings', async () => {
  const endpoint = '/users/me/settings/sendAs';
  const allowed = (request: Record<string, unknown>) =>
    is_listed_read('people', 'gmail', 'request', request);
  expect(allowed({ method: 'GET', endpoint })).toBe(false);
  expect(allowed({ method: 'GET', endpoint, query: { fields: 'sendAs(signature)' } })).toBe(false);
  const own = await own_addresses({
    entered: [],
    approved: [
      {
        service: 'gmail',
        async read(request) {
          expect(allowed(request)).toBe(true);
          if (request.endpoint === '/users/me/profile') return { emailAddress: 'Me@home.example' };
          expect(request.query.fields).toBe('sendAs(sendAsEmail,verificationStatus)');
          return {
            sendAs: [
              { sendAsEmail: 'work@team.example', verificationStatus: 'accepted' },
              { sendAsEmail: 'new@team.example', verificationStatus: 'pending' },
              { sendAsEmail: 'unknown@team.example' },
            ],
          };
        },
      },
    ],
  });
  expect(own).toEqual(['me@home.example', 'work@team.example']);
});

test('only current accounts contribute and a personal entry survives removal', async () => {
  const entered = ['me@home.example'];
  const own = await own_addresses({
    entered,
    approved: [{ service: 'whatsapp', number: '+1 202 555 0100' }, { service: 'imessage' }],
  });
  expect(own).toEqual(['me@home.example', '+12025550100']);
  const recipients = ['Me@home.example', '0012025550100', '2025550100', '123@lid'];
  expect([...other_addresses(recipients, own)]).toEqual([]);
  const after = await own_addresses({ entered, approved: [] });
  expect([...other_addresses(recipients, after)]).toEqual(['+12025550100']);
  const colleague = await own_addresses({ entered: [], approved: [] });
  expect([...other_addresses(recipients, colleague)]).toEqual(['me@home.example', '+12025550100']);
});
