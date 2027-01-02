/**
 * The text that puts pages and choices in order. Between two of them there is always a new one, so
 * a move writes one row. The first letter says how many digits the whole number has, and the rest
 * is a fraction. So a long list that only grows at its ends keeps short texts.
 */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LAST = DIGITS.at(-1)!;
const digit = (text: string): number => DIGITS.indexOf(text);

/** `a` has one digit and `b` has two. Below zero, `Z` has one and `Y` has two. */
function whole(order: string): string {
  const head = order.charCodeAt(0);
  return order.slice(0, head >= 97 ? head - 95 : 92 - head);
}
export function is_order(text: string): boolean {
  return (
    /^[A-Za-z][0-9A-Za-z]+$/.test(text) &&
    whole(text).length === whole(text[0]!.padEnd(DIGITS.length, '0')).length &&
    (text === whole(text) || !text.endsWith('0'))
  );
}
/** The next whole number in this direction. */
function step(number: string, by: 1 | -1): string {
  const head = number[0]!;
  const digits = [...number.slice(1)];
  for (let at = digits.length - 1; at >= 0; at--) {
    const next = DIGITS[digit(digits[at]!) + by];
    digits[at] = next ?? (by === 1 ? '0' : LAST);
    if (next !== undefined) return head + digits.join('');
  }
  if (by === 1 && head === 'Z') return 'a0';
  if (by === -1 && head === 'a') return `Z${LAST}`;
  const grows = by === 1 ? head >= 'a' : head <= 'Z';
  if (grows) digits.push(digits[0]!);
  else digits.pop();
  return String.fromCharCode(head.charCodeAt(0) + by) + digits.join('');
}
/** A fraction between two others. Null is one, and no fraction ends with a zero. */
function middle(low: string, high: string | null): string {
  if (high !== null) {
    let same = 0;
    while ((low[same] ?? '0') === high[same]) same++;
    if (same > 0) return high.slice(0, same) + middle(low.slice(same), high.slice(same));
  }
  const from = low ? digit(low[0]!) : 0;
  const to = high === null ? DIGITS.length : digit(high[0]!);
  if (to - from > 1) return DIGITS[(from + to) >> 1]!;
  if (high !== null && high.length > 1) return high[0]!;
  return DIGITS[from]! + middle(low.slice(1), null);
}
/** An order after `low` and before `high`. Null is the start or the end. */
export function order_between(low: string | null, high: string | null): string {
  if (low === null && high === null) return 'a0';
  if (high === null) return step(whole(low!), 1);
  if (low === null) return whole(high) < high ? whole(high) : step(whole(high), -1);
  const from = whole(low);
  if (from === whole(high)) return from + middle(low.slice(from.length), high.slice(from.length));
  const next = step(from, 1);
  return next < high ? next : from + middle(low.slice(from.length), null);
}
