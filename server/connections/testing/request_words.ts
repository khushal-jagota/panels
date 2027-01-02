import { expect } from 'vitest';
import { card_words } from '../cards/logic/card_words.ts';
import { request_words } from '../cards/logic/request_words.ts';

/** A request must keep every destination and value, even when the label changes. */
export function check_request_words(): void {
  const request = (
    input: object,
    tool: string | null = null,
    service = 'notes',
    done_by: 'connector' | 'agent' = 'connector',
  ) =>
    card_words({
      state: 'pending',
      card: {
        type: 'action',
        service,
        service_name: 'Notes',
        account_name: 'Sam',
        account_id: 'one',
        tool,
        input: JSON.stringify(input),
        tools: [],
        description: null,
        effect: 'unknown',
        used: false,
        outcome: null,
        failure: null,
        done_by,
      },
    });
  const endpoint = '/v1/entries/123?mode=all';
  const date = '2027-01-08T13:00:00+03:15';
  expect(
    request({
      method: 'PATCH',
      endpoint,
      headers: { 'X-Name': 'a\u200Bb' },
      query: { active: false },
      body: {
        start: { dateTime: date },
        subject: 'Next visit',
        people: [{ ids: [0, ''] }, { ids: [] }],
        note: null,
        extra: {},
        text: 'one\ntwo',
      },
    }),
  ).toMatchObject({
    title: 'Change entry',
    line: 'Notes, Sam',
    parts: [
      { code: 'PATCH ' + endpoint },
      { strong: 'Next visit' },
      { row: 'Active', v: 'false' },
      { row: 'Start', v: '8 January 2027, 13:00 (UTC+03:15)', date },
      { row: 'People 1 ids', v: '0, Empty' },
      { row: 'People 2 ids', v: 'Empty' },
      { row: 'Note', v: 'null' },
      { row: 'Extra', v: 'Empty' },
      { row: 'Headers X name', v: 'a[U+200B]b' },
      { text: 'one\ntwo', label: '' },
    ],
  });
  expect(request({ method: 'POST', endpoint, body: [] }).title).toBe('Send a request to Notes');
  expect(request({ method: 'GET', endpoint: '/v2/me' }).title).toBe('Send a request to Notes');
  expect(request({ method: 'DELETE', endpoint }).title).toBe('Delete entry');
  expect(request({ method: 'GET', endpoint: '/v1/entries' }).title).toBe('Read entries');
  expect(request({}, 'list_notes')).toMatchObject({ title: 'List notes', parts: [] });
  expect(request({}, 'list_Notes', 'mcp:added').title).toBe('list_Notes');
  const push = request(
    {
      repository: 'oak/shop',
      changes: [
        { ref: 'refs/heads/main', before: 'a1', after: 'b2' },
        { ref: 'refs/heads/old', before: 'c3', after: null },
      ],
    },
    'push_with_git',
    'github',
    'agent',
  );
  expect(push.title).toBe('Push to oak/shop');
  expect(push.parts).toMatchObject([
    { row: 'main\na1 → b2', v: 'New commits' },
    { row: 'old\nc3', v: 'Deleted' },
  ]);
  // Older apps still read the summary of a closed card.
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
}
