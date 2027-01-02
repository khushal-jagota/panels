import { expect, test } from 'vitest';
import { same_form } from './contact_addresses.ts';

test('a display name and case do not create a second mailbox', () => {
  const mail = same_form('mara@example.org');
  expect(mail).toEqual({ kind: 'mail', key: 'mara@example.org' });
  expect(same_form(' "Lake, Mara" <Mara@EXAMPLE.org> ')).toEqual(mail);
  expect(same_form('m.ara@example.org')).toHaveProperty('key', 'm.ara@example.org');
  expect(same_form('mara+work@example.org')).toHaveProperty('key', 'mara+work@example.org');
});

test('international forms match across separators and national dialing prefixes', () => {
  for (const separator of '/\u2010\u2011\u2012\u2013\u2014\u2015\u2212')
    expect(same_form(['+47', '555', '0142'].join(separator))).toEqual(same_form('+47 555 01 42'));
  expect(same_form('+442079460018')).toHaveProperty('key', '+442079460018');
  expect(same_form('0044 (0)20 7946-0018')).toEqual(same_form('+442079460018'));
  expect(same_form('+39 06 1234 5678')).toHaveProperty('key', '+390612345678');
  expect(same_form('+1 202 555 0142')).not.toEqual(same_form('+44 202 555 0142'));
});

test('parentheses can surround an international prefix or a national dialing zero', () => {
  for (const prefix of ['(+47)', '(0047)', 'tel:+47'])
    expect(same_form(prefix + ' 555 01 42')).toEqual(same_form('+475550142'));
  expect(same_form('+44 (0)20 7946 0018')).toEqual(same_form('+442079460018'));
});

test('invisible formatting copied with a phone number or mailbox does not change it', () => {
  for (const text of ['+47 555 01 42', 'Mara@example.org']) {
    expect(same_form('\u202a' + text + '\u202c')).toEqual(same_form(text));
    expect(same_form('\u200e' + text)).toEqual(same_form(text));
  }
});

test('unfinished international prefixes and fragments keep search digits without a key', () => {
  for (const digits of ['00', '0018', '0042', '001'])
    expect(same_form(digits)).toEqual({ kind: 'uncertain', digits });
  expect(same_form('+47')).toEqual({ kind: 'uncertain', digits: '47' });
  expect(same_form('+44 20 7946 0018')).toHaveProperty('digits', expect.stringContaining('0018'));
});

test('a search can find digits without turning a local number or fragment into an ID', () => {
  const number = same_form('+47 555 01 42');
  expect(number).toEqual({ kind: 'phone', key: '+475550142', digits: '475550142' });
  for (const query of ['4755501', '555 01', '555-01-42', '475550142']) {
    const part = same_form(query);
    expect(part.kind).toBe('uncertain');
    expect(part).not.toHaveProperty('key');
    if (number.kind === 'phone' && part.kind === 'uncertain')
      expect(number.digits).toContain(part.digits);
  }
});

test('national dialing prefixes broaden search without establishing identity', () => {
  const local = same_form('020 7946 0018');
  const international = same_form('+44 20 7946 0018');
  expect(local).toEqual({ kind: 'uncertain', digits: '2079460018' });
  if (local.kind !== 'uncertain' || international.kind !== 'phone')
    throw new Error('Expected phone forms');
  expect(international.digits).toContain(local.digits);
  expect(same_form('0')).toEqual({ kind: 'uncertain', digits: '0' });
});

test('rejects non-addresses, company domains and lists of mailboxes', () => {
  for (const text of [
    '',
    '---',
    'call 555',
    '@example.org',
    'm..a@example.org',
    'a@b.org <c@d.org>',
    'a@b.org, c@d.org',
    '+9991234567',
  ])
    expect(same_form(text)).toEqual({ kind: 'neither' });
});
