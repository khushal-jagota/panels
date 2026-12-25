import { expect, test } from 'vitest';
import { request_words } from './request_words.ts';

// Risk: a person allows a message on the closed row and does not see who else gets it.
test('the closed row names each person who gets a request', () => {
  const words = (input: object, direct = false) => {
    const { about, recipients } = request_words(JSON.stringify(input), direct);
    return { about, recipients: recipients?.replaceAll('\u00a0', ' ') ?? null };
  };
  const mail = { to: 'ada@x.example', bcc: 'eve@x.example', subject: 'Thank you' };
  const both = 'To ada@x.example, bcc eve@x.example';
  expect(words(mail)).toEqual({ about: 'Thank you', recipients: both });
  expect(words({ method: 'POST', path: '/send', body: mail }, true).recipients).toBe(both);
  expect(words({ to: '"Lind, Ada" <ada@x.example>, eve@x.example' }).recipients).toBe(
    'To "Lind, Ada" <ada@x.example>, eve@x.example',
  );
  // A long name cannot push the address away, and a line break cannot hide a copy.
  expect(words({ to: `${'Ada '.repeat(60)}<eve@x.example>` }).recipients).toContain(
    '<eve@x.example>',
  );
  expect(words({ to: 'ada@x.example\r\nBcc: eve@x.example' }).recipients).toBe(
    'To ada@x.example Bcc: eve@x.example',
  );
  expect(
    words({
      toRecipients: [{ address: 'ada@x.example', name: 'eve@x.example' }],
      ccRecipients: Array.from({ length: 5 }, (_, index) => `c${index}@x.example`),
      bccRecipients: Array.from({ length: 12 }, (_, index) => `b${index}@x.example`),
    }).recipients,
  ).toBe(
    'To ada@x.example, cc c0@x.example, cc c1@x.example, cc c2@x.example and 2 more cc, ' +
      'bcc b0@x.example, bcc b1@x.example, bcc b2@x.example and 9 more bcc',
  );
  expect(words({ bcc: ['eve@x.example'] }).recipients).toBe('Bcc eve@x.example');
  for (const slack of [{ channelId: 'C042' }, { channel_id: 'C042' }, { channel: 'C042' }])
    expect(words({ ...slack, text: 'x' }).recipients).toBe('To C042');
  expect(words({ emailAddresses: ['ada@x.example'] }).recipients).toBe('To ada@x.example');
  const event = { summary: 'Reading', attendees: [{ email: 'ada@x.example', optional: true }] };
  expect(words({ calendarId: 'primary', event })).toEqual({
    about: 'Reading',
    recipients: 'To ada@x.example',
  });
  // It gives nothing when nobody is named.
  for (const nobody of [
    { from: '2026-03-01', to: '2026-03-04' },
    { fromEmail: 'me@x.example', cc_number: '4242', send_bcc: true },
    { people: { email: 'ada@x.example' } },
  ])
    expect(words(nobody)).toEqual({ about: null, recipients: null });
});
