/** The plain text form of a proposal in parts: Markdown for older apps, search and notices. */
import { whole_reference } from './addresses.ts';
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

const FIRST_MARK = /^\s*===[ \t]*([\w-]+)[ \t]*=*[ \t]*(?:\r?\n|$)/;
/** True for a text in parts that the stage does not have. A `===` line further down is content. */
export function has_unknown_parts(structure: ProposalStructure, text: string): boolean {
  const first = FIRST_MARK.exec(text)?.[1];
  return is_one_text(structure) && first !== undefined && first !== structure[0]!.id;
}
const MARK_OR_CODE =
  /^ {0,3}(`{3,}|~{3,})[^]*?(?:^ {0,3}\1[`~]*[ \t]*$|$(?![^]))|^===[ \t]*([\w-]+)[ \t]*=*[ \t]*$|^---[ \t]+([\w-]+)[ \t]*$|^@(\S+\.\w+)[ \t]*$/gm;
/** What a reader sees of a text in parts that lost its card. Some Tickets hold such a text. */
export function without_part_marks(ticket_id: string, text: string): string {
  if (!FIRST_MARK.test(text)) return text;
  const name = (id: string) => id[0]!.toUpperCase() + id.slice(1).replace(/[-_]/g, ' ');
  return text.replace(MARK_OR_CODE, (whole, _fence, part, inner, file) => {
    if (part) return `### ${name(part)}\n`;
    if (inner) return `**${name(inner)}**\n`;
    if (!file) return whole;
    // Only a file of the Ticket has an address. HTML that stood in the text has none.
    return file.startsWith('artifacts/')
      ? `[Open the file](${whole_reference(ticket_id, file)})`
      : `\`${file}\``;
  });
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
