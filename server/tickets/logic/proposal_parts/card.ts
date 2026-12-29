/** The values that a card draws, from the values of a filed text. */
import {
  type CardValue,
  type CardValues,
  type PartValue,
  type PartValues,
  type ProposalPart,
} from './contracts.ts';
import { map_content } from './content.ts';
import { is_items } from './kinds.ts';

/** A text with the address of each file that it shows. */
export const with_addresses = (text: string, address: (path: string) => string): string =>
  map_content(text, { html: (html) => html, file: (path) => address(path) || null });

/** Each file and HTML part gets its address in place of its path. */
export function card_values(
  parts: readonly ProposalPart[],
  values: PartValues,
  o: {
    text: (value: string) => string;
    address: (path: string) => string;
    byte_count: (path: string) => number;
  },
): CardValues {
  const card_value = (part: ProposalPart, value: PartValue): CardValue => {
    if (is_items(part))
      return (value as readonly PartValues[]).map((item) => card_values(part.parts, item, o));
    if (part.kind === 'images')
      return (value as { caption: string; path: string }[]).map(({ caption, path }) => ({
        caption,
        byte_count: o.byte_count(path),
        address: o.address(path),
      }));
    if (part.kind === 'anything') return o.text(with_addresses(value as string, o.address));
    if (part.kind === 'html') return { address: o.address(value as string) };
    if (part.kind === 'file') {
      const path = value as string;
      const name = path.split('/').at(-1)!;
      return { address: o.address(path), name, byte_count: o.byte_count(path) };
    }
    return typeof value === 'string'
      ? o.text(value)
      : (value as string[][]).map((row) => row.map(o.text));
  };
  const card: Record<string, CardValue> = Object.create(null);
  for (const part of parts) {
    if (!Object.hasOwn(values, part.id)) continue;
    const value = values[part.id];
    if (value !== undefined) card[part.id] = card_value(part, value);
  }
  return card;
}
