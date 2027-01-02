import { expect, test } from 'vitest';
import { address_of, read_address } from './thing_address.ts';

// A link stays in texts for years, so each form that was ever written must open the same thing.
test('an address of a thing reads back, and each old address of a Ticket still opens it', () => {
  const day = '2027-03-02T09:30:00+01:00';
  const event = { kind: 'event', id: 'weekly/stand up?' } as const;
  expect(read_address(address_of(event, day))).toEqual({ ...event, part: day });
  expect(read_address(address_of(event))).toEqual({ ...event, part: null });

  const ticket = { kind: 'ticket', id: 't_ab12cd34' } as const;
  expect(address_of(ticket)).toBe('#/workspace/t_ab12cd34');
  const home = 'https://home.example.test';
  for (const text of [
    '#/workspace/t_ab12cd34',
    '/#/workspace/t_ab12cd34?conversation=conv_1',
    '#/workspace/manager/m_ab12cd34/t_ab12cd34',
    '#/workspace/item/m_ab12cd34/t_ab12cd34',
    `${home}/#/workspace/t_ab12cd34`,
  ])
    expect(read_address(text, [home])).toEqual({ ...ticket, part: null });

  for (const text of [
    '#/workspace/m_ab12cd34',
    '#/workspace/chief-of-staff',
    '#/calendar/event/%E0%A4%A',
    `${home}.evil.example.test/#/workspace/t_ab12cd34`,
    'https://other.example.test/#/workspace/t_ab12cd34',
  ])
    expect(read_address(text, [home])).toBeNull();
});
