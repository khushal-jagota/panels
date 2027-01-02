import { expect, it } from 'vitest';
import type { FieldType } from '../../shared/notebook.ts';
import { meaning_of } from '../../shared/field_types.ts';
import { is_order, order_between } from './order.ts';

it('always finds an order between two others, and stays short at the ends', () => {
  const orders = ['a0'];
  for (let at = 0; at < 3000; at++) orders.push(order_between(orders.at(-1)!, null));
  for (let at = 0; at < 3000; at++) orders.unshift(order_between(null, orders[0]!));
  expect(Math.max(...orders.map(({ length }) => length))).toBeLessThan(5);
  // The same place again and again, and then places all over the list.
  for (let at = 0; at < 200; at++) orders.splice(50, 0, order_between(orders[49]!, orders[50]!));
  for (let at = 0; at < 2000; at++) {
    const place = 1 + ((at * 7919) % (orders.length - 1));
    orders.splice(place, 0, order_between(orders[place - 1]!, orders[place]!));
  }
  expect(orders.every(is_order)).toBe(true);
  expect(orders.every((order, at) => at === 0 || orders[at - 1]! < order)).toBe(true);
  expect(['', 'a', 'a10', 'b0', 'a0-'].some(is_order)).toBe(false);
});

it('reads words as each type does, and leaves what does not fit as it was written', () => {
  const means = (type: FieldType, words: string): unknown => {
    const read = meaning_of(type, [], { is: 'written', words })!;
    return read.is === 'number' ? read.number : read.is === 'day' ? read.day : read.is;
  };
  const numbers = ['1,200', '1.200,50', '1 200', '1,5', '-3', '1.234.567', '12 apples', '1e400'];
  expect(numbers.map((words) => means({ is: 'number' }, words))).toEqual([
    ...[1200, 1200.5, 1200, 1.5, -3, 1_234_567],
    ...['does_not_fit', 'does_not_fit'],
  ]);
  const money = ['€1,200', '1.200,50 €', '-€5', '€ -5', 'EUR 7', '7', '$1,200', '7 USD', '€'];
  expect(money.map((words) => means({ is: 'money', currency: 'EUR' }, words))).toEqual([
    ...[1200, 1200.5, -5, -5, 7, 7],
    ...['does_not_fit', 'does_not_fit', 'does_not_fit'],
  ]);
  const date: FieldType = { is: 'date', every_year: false, remind_on_the_day: false };
  expect(['2027-02-28', '2027-02-30', 'friday'].map((words) => means(date, words))).toEqual([
    ...['2027-02-28', 'does_not_fit', 'does_not_fit'],
  ]);
});
