/** The plain text form of a proposal in parts: Markdown for older apps, search and notices. */
import { with_addresses } from './card.ts';
import {
  is_one_text,
  type PartValue,
  type PartValues,
  type ProposalStructure,
  type SimplePart,
} from './contracts.ts';
import { is_items } from './kinds.ts';

const CURRENCY = /^[$€£]$/;
/** `1240.5` with `$` reads `$1,240.5`. A percent stands next to its number, a word after a space. */
export function shown_number(value: string, unit = ''): string {
  const [, sign, whole, rest = ''] = /^([+-]?)(\d+)(\.\d+)?$/.exec(value)!;
  const figure =
    sign!.replace('-', '−') +
    (CURRENCY.test(unit) ? unit : '') +
    whole!.replace(/\B(?=(\d{3})+$)/g, ',') +
    rest;
  return unit === '%' ? figure + '%' : unit && !CURRENCY.test(unit) ? `${figure} ${unit}` : figure;
}

const row = (cells: readonly string[]) =>
  `| ${cells.map((cell) => cell.replaceAll('|', '\\|')).join(' | ')} |`;

function part_text(part: SimplePart, value: PartValue, link: (path: string) => string): string {
  switch (part.kind) {
    case 'text':
    case 'choice':
    case 'draft':
      return value as string;
    case 'anything':
      return with_addresses(value as string, link);
    case 'number':
      return shown_number(value as string, part.unit);
    case 'table':
      return [part.columns, part.columns.map(() => '---'), ...(value as string[][])]
        .map(row)
        .join('\n');
    case 'images':
      return (value as { caption: string; path: string }[])
        .map(({ caption, path }) => `![${caption}](${link(path)})`)
        .join('\n\n');
    case 'file':
      return `[${(value as string).split('/').at(-1)}](${link(value as string)})`;
    case 'html':
      return `[Open the HTML](${link(value as string)})`;
  }
}

export function plain_text(
  structure: ProposalStructure,
  values: PartValues,
  link: (path: string) => string,
): string {
  const [first] = structure;
  if (is_one_text(structure)) return part_text(first as SimplePart, values[first!.id]!, link);
  const sections: string[] = [];
  for (const part of structure) {
    const value = values[part.id];
    if (value === undefined) continue;
    if (!is_items(part)) {
      sections.push(`### ${part.label}\n\n${part_text(part, value, link)}`);
      continue;
    }
    (value as readonly PartValues[]).forEach((item, index) => {
      const inner = part.parts
        .filter(({ id }) => item[id] !== undefined)
        .map((q) => `**${q.label}**\n\n${part_text(q, item[q.id]!, link)}`);
      sections.push([`### ${part.label} ${index + 1}`, ...inner].join('\n\n'));
    });
  }
  return sections.join('\n\n');
}
