/**
 * The filed text of a proposal in parts: a `=== id` line above each part, and a `--- id` line
 * above each part of an item. A line in a code block is never a heading. Outside a code block,
 * a space before the line makes it content. One text needs no heading, and stays to the letter.
 */
import { is_one_text, type ItemsPart, type ProposalStructure } from './contracts.ts';

/** The content under each heading. Only `items` parts can repeat, once for each item. */
export type PartBlocks = Map<string, string[]>;
export interface SplitText {
  readonly blocks: PartBlocks;
  /** Each problem names the part or the line that it is about. */
  readonly problems: readonly PartProblem[];
}
export type PartProblem = readonly [where: string, what: string];

/** Leave out blank lines around the content. A space before its first word stays: it can matter. */
const content = (text: string) => text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();

function split_headings(
  text: string,
  heading: RegExp,
  known: ReadonlyMap<string, { readonly kind: string }>,
  mark: string,
  owner: string,
): SplitText {
  const problems: PartProblem[] = [];
  const blocks: PartBlocks = new Map();
  let current: string | null = null;
  let lines: string[] = [];
  let fence: string | null = null;
  const close = () => {
    const body = content(lines.join('\n'));
    lines = [];
    if (current === null) {
      if (body)
        problems.push([
          'first line',
          `text before the first ${mark} line. Put it in a part, or remove it.`,
        ]);
    } else blocks.set(current, [...(blocks.get(current) ?? []), body]);
  };
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const marks = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      if (
        marks &&
        marks[1]![0] === fence[0] &&
        marks[1]!.length >= fence.length &&
        !marks[2]!.trim()
      )
        fence = null;
    } else if (marks) fence = marks[1]!;
    else {
      const found = heading.exec(line);
      if (found) {
        close();
        current = found[1]!;
        const part = known.get(current);
        if (!part)
          problems.push([
            current,
            `is not a part of ${owner}. The parts are: ${[...known.keys()].join(', ')}. To keep that line as content, put a space before it.`,
          ]);
        else if (blocks.has(current) && part.kind !== 'items')
          problems.push([
            current,
            'appears twice. Write it once. To keep that line as content, put a space before it.',
          ]);
        continue;
      }
    }
    lines.push(line);
  }
  if (fence !== null)
    problems.push([
      current ?? 'first line',
      'a code block is not closed. Close it with ``` on its own line.',
    ]);
  close();
  return { blocks, problems };
}

export function split_parts(structure: ProposalStructure, text: string): SplitText {
  if (is_one_text(structure)) {
    const { id } = structure[0]!;
    const body = text.replace(new RegExp(`^\\s*===[ \\t]*${id}[ \\t]*=*[ \\t]*(?:\\r?\\n|$)`), '');
    return { blocks: new Map([[id, [body]]]), problems: [] };
  }
  return split_headings(
    text,
    /^===\s*([\w-]+)\s*=*\s*$/,
    new Map(structure.map((part) => [part.id, part])),
    '===',
    'this stage',
  );
}
export function split_item(part: ItemsPart, text: string): SplitText {
  return split_headings(
    text,
    /^---[ \t]+([\w-]+)[ \t]*$/,
    new Map(part.parts.map((inner) => [inner.id, inner])),
    '---',
    `"${part.id}"`,
  );
}

/** In the order of the structure, so the same content always gives the same text. */
export function join_parts(structure: ProposalStructure, blocks: PartBlocks): string {
  if (is_one_text(structure)) return blocks.get(structure[0]!.id)?.[0] ?? '';
  return structure
    .flatMap(({ id }) => (blocks.get(id) ?? []).map((body) => `=== ${id}\n${body}`))
    .join('\n');
}
export function join_item(part: ItemsPart, blocks: PartBlocks): string {
  return part.parts
    .flatMap(({ id }) => (blocks.get(id) ?? []).map((body) => `--- ${id}\n${body}`))
    .join('\n');
}

/**
 * Put the new parts over the last text. A part that is not in the new text stays. A heading with
 * nothing below it removes its part.
 */
export function merge_parts(last: PartBlocks, sent: PartBlocks): PartBlocks {
  const merged = new Map(last);
  for (const [id, bodies] of sent) {
    const filled = bodies.filter(Boolean);
    if (filled.length) merged.set(id, filled);
    else merged.delete(id);
  }
  return merged;
}
