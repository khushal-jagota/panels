/** Read one filing: put it over the last text, check it, and say everything that is wrong. */
import type {
  FiledParts,
  PartValue,
  PartValues,
  ProposalPart,
  ProposalStructure,
  SimplePart,
} from './contracts.ts';
import {
  count_range,
  file_reference,
  html_reference,
  is_items,
  part_rule,
  read_part,
  type FindReference,
} from './kinds.ts';
import {
  join_item,
  join_parts,
  merge_parts,
  split_item,
  split_parts,
  type PartBlocks,
  type PartProblem,
} from './text.ts';

/** Change the content of each part, also inside items. `address` is `demo`, or `flats.2.demo`. */
function map_blocks(
  structure: ProposalStructure,
  blocks: PartBlocks,
  change: (part: SimplePart, body: string, address: string) => string,
): PartBlocks {
  const mapped: PartBlocks = new Map(blocks);
  for (const part of structure) {
    const bodies = blocks.get(part.id);
    if (!bodies) continue;
    mapped.set(
      part.id,
      bodies.map((body, index) => {
        if (!is_items(part)) return change(part, body, part.id);
        const { blocks: inner, problems } = split_item(part, body);
        // Text with a wrong heading stays as it is, so the check can name what is wrong.
        if (problems.length) return body;
        return join_item(
          part,
          new Map(
            part.parts
              .filter(({ id }) => inner.has(id))
              .map((q) => [
                q.id,
                [change(q, inner.get(q.id)![0]!, `${part.id}.${index + 1}.${q.id}`)],
              ]),
          ),
        );
      }),
    );
  }
  return mapped;
}

/** The files that a text names, so that the command can send them first. */
export function named_files(structure: ProposalStructure, text: string): string[] {
  const paths = new Set<string>();
  map_blocks(structure, split_parts(structure, text).blocks, (part, body) => {
    if (part.kind === 'images')
      for (const found of body.matchAll(/^\s*!\[.*\]\(<?(.+?)>?\)\s*$/gm)) paths.add(found[1]!);
    else if (part.kind === 'file' && body) paths.add(file_reference(body));
    else if (part.kind === 'html' && html_reference(body)) paths.add(html_reference(body)!);
    return body;
  });
  return [...paths];
}

/** Move HTML that stands in the text beside it. The text then names it by its part. */
function move_html_out(structure: ProposalStructure, blocks: PartBlocks) {
  const html = new Map<string, string>();
  const moved = map_blocks(structure, blocks, (part, body, address) => {
    if (part.kind !== 'html' || !/<[a-z!]/i.test(body)) return body;
    const path = `${address}.html`;
    html.set(path, body);
    return `@${path}`;
  });
  return { blocks: moved, html };
}
/** The same for the command, which sends the HTML as a file. Text with a mistake stays whole. */
export function send_html_apart(structure: ProposalStructure, text: string) {
  const { blocks, problems } = split_parts(structure, text);
  if (problems.length) return { text, html: new Map<string, string>() };
  const moved = move_html_out(structure, blocks);
  return moved.html.size
    ? { text: join_parts(structure, moved.blocks), html: moved.html }
    : { text, html: moved.html };
}

function read_parts(
  parts: readonly ProposalPart[],
  blocks: PartBlocks,
  find: FindReference,
  heading: '===' | '---' = '===',
): { values: PartValues; problems: PartProblem[] } {
  const values: Record<string, PartValue> = Object.create(null);
  const problems: PartProblem[] = [];
  for (const part of parts) {
    const bodies = (blocks.get(part.id) ?? []).filter(Boolean);
    if (!bodies.length) {
      if (!part.optional)
        problems.push([
          part.id,
          `is missing. ${is_items(part) ? `Start each one with ${heading} ${part.id}.` : part_rule(part).split('\n')[0]}`,
        ]);
      continue;
    }
    if (is_items(part)) {
      if ((part.min && bodies.length < part.min) || (part.max && bodies.length > part.max))
        problems.push([
          part.id,
          `${bodies.length} given. This part takes ${count_range(part, 'item', 'items').toLowerCase()}.`,
        ]);
      values[part.id] = bodies.map((body, index) => {
        const item = split_item(part, body);
        const inner = read_parts(part.parts, item.blocks, find, '---');
        for (const [where, what] of item.blocks.size
          ? [...item.problems, ...inner.problems]
          : [
              [
                'content',
                `has no --- lines. Write ${part.parts.map((q) => `--- ${q.id}`).join(', ')}.`,
              ] as const,
            ])
          problems.push([`${part.id} ${index + 1}, ${where}`, what]);
        return inner.values;
      });
      continue;
    }
    const reading = read_part(part, bodies[0]!, find);
    for (const problem of reading.problems) problems.push([part.id, problem]);
    if (reading.value !== null) values[part.id] = reading.value;
  }
  return { values, problems };
}

/** The values of a text that passed the check when it was filed. */
export function filed_values(structure: ProposalStructure, filed_text: string): PartValues {
  return read_parts(structure, split_parts(structure, filed_text).blocks, () => null).values;
}

export type Filing =
  | { readonly refusal: string }
  | {
      readonly refusal: null;
      readonly text: string;
      readonly values: PartValues;
      /** Null when Panels had no last text. */
      readonly parts: FiledParts | null;
    };

export function read_filing(
  structure: ProposalStructure,
  sent_text: string,
  o: {
    /** The text that Panels has: after Send back, or before an edit. */
    last: string | null;
    /**
     * An edit replaces the whole text. Only the HTML parts, which the editor does not show, stay
     * as they are.
     */
    edit?: boolean;
    /** The path that a named file has in the filed text. */
    own_path: (reference: string) => string;
    /** Receives the HTML that stood in the text, before any file is looked for. */
    take_html: (html: ReadonlyMap<string, string>) => void;
    find: FindReference;
  },
): Filing {
  const sent = split_parts(structure, sent_text);
  if (!sent.blocks.size)
    return {
      refusal: `Not filed. This stage takes parts, and no === lines were found.\n\n${filing_instructions(structure)}`,
    };
  const { blocks, html } = move_html_out(structure, sent.blocks);
  o.take_html(html);
  const of_html = (id: string) => structure.find((part) => part.id === id)?.kind === 'html';
  const own = map_blocks(structure, blocks, (part, body) =>
    part.kind === 'images'
      ? body.replace(/\]\(<?(.+?)>?\)\s*$/gm, (_, path: string) => `](${o.own_path(path)})`)
      : part.kind === 'file'
        ? o.own_path(file_reference(body))
        : part.kind === 'html' && html_reference(body)
          ? `@${o.own_path(html_reference(body)!)}`
          : body,
  );
  const last = o.last === null ? null : split_parts(structure, o.last).blocks;
  const stays = new Map([...(last ?? [])].filter(([id]) => !o.edit || of_html(id)));
  const merged = merge_parts(stays, own);
  const { values, problems } = read_parts(structure, merged, o.find);
  const all = [...sent.problems, ...problems];
  if (o.edit)
    for (const id of own.keys())
      if (of_html(id)) all.push([id, 'holds HTML. It stays as it is. Remove it from this text.']);
  if (all.length)
    return {
      refusal: refusal_text(all, o.edit ? 'edit' : last !== null ? 'send_back' : 'first_filing'),
    };
  const ids = structure.map((part) => part.id);
  return {
    refusal: null,
    text: join_parts(structure, merged),
    values,
    parts: last && {
      changed: ids.filter((id) => own.has(id) && merged.has(id)),
      removed: ids.filter((id) => own.has(id) && !merged.has(id) && last.has(id)),
      kept: ids.filter((id) => !own.has(id) && merged.has(id)),
    },
  };
}

/** The content of one part of a filed text, or null if it is not there. */
export function filed_part_text(
  structure: ProposalStructure,
  text: string,
  [id, index, inner]: readonly string[],
): string | null {
  const bodies = split_parts(structure, text).blocks.get(id!);
  if (!bodies) return null;
  if (index === undefined) return bodies.join(`\n=== ${id}\n`);
  const part = structure.find((candidate) => candidate.id === id);
  const body = bodies[Number(index) - 1];
  if (!part || !is_items(part) || body === undefined) return null;
  return inner === undefined ? body : (split_item(part, body).blocks.get(inner)?.[0] ?? null);
}

/** One line for each problem, under what it is about. */
export function problem_lines(problems: readonly PartProblem[]): string {
  const width = Math.max(...problems.map(([where]) => where.length));
  return problems.map(([where, what]) => `  ${where.padEnd(width)}  ${what}`).join('\n');
}
const LAST_LINES = {
  first_filing: 'The rest is fine. Fix these and file the whole text again.',
  send_back: 'The rest is fine. Fix these and send the same parts again.',
  edit: 'The rest is fine.',
};
function refusal_text(problems: readonly PartProblem[], filing: keyof typeof LAST_LINES): string {
  const count = new Set(problems.map(([where]) => where)).size;
  const start = `Not ${filing === 'edit' ? 'saved' : 'filed'}. ${count} part${count === 1 ? ' needs' : 's need'} a change:`;
  // A person reads the refusal of an edit in the app, where columns of spaces do not line up.
  return filing === 'edit'
    ? [start, ...problems.map((problem) => problem.join(': ')), LAST_LINES.edit].join('\n\n')
    : [start, problem_lines(problems), LAST_LINES[filing]].join('\n');
}

/**
 * What a person edits: the filed text without its HTML parts. HTML inside an item keeps the one
 * line that names it, so it stays with its item when somebody moves or removes one.
 */
export function editable_text(structure: ProposalStructure, filed_text: string): string {
  const { blocks } = split_parts(structure, filed_text);
  return join_parts(
    structure.filter((part) => part.kind !== 'html'),
    blocks,
  );
}

/** Each part, as the agent writes it. */
export function part_instructions(structure: ProposalStructure): string {
  const parts = structure.map((part) => {
    const optional = part.optional ? '   (optional: leave out the line if you have nothing)' : '';
    const rule = is_items(part)
      ? `${part.guidance}\n${part_rule(part)}`
      : `${part_rule(part)}\n${part.guidance}`;
    return `=== ${part.id}${optional}\n${rule}`;
  });
  return [
    `It has ${structure.length} part${structure.length === 1 ? '' : 's, in this order'}.\nStart each part with its === line. Write only that part's content below it.`,
    ...parts,
  ].join('\n\n');
}
/** What the agent reads before it writes. */
export function filing_instructions(structure: ProposalStructure): string {
  return `File this stage with panels ticket propose, as one text on stdin. ${part_instructions(structure)}`;
}

/** What the agent reads when Panels still has its last text. */
export function change_instructions(structure: ProposalStructure, field: string): string {
  const items = structure.filter(is_items).map((part) => `"${part.id}"`);
  const html = structure.find((part) => part.kind === 'html');
  return [
    'Regular Staff kept your last text. File only the parts that change. All other parts stay as they are.',
    'To remove an optional part, send its === line with nothing below it.',
    ...(items.length ? [`Send all of ${items.join(', ')} again if one of them changes.`] : []),
    ...(html
      ? [
          'For a small change in HTML, print the part into a file in artifacts/, edit the file, and send @artifacts/name.html.',
        ]
      : []),
    `Read your last text with panels ticket show ${field}, or one part with panels ticket show ${field}.${(html ?? structure[0]!).id}.`,
  ].join('\n');
}

/** The filed text for an agent: links open the copies that Panels keeps, and HTML is one line. */
export function agent_text(
  structure: ProposalStructure,
  filed_text: string,
  o: {
    link: (path: string) => string;
    html_line: (path: string, address: string) => string;
  },
): string {
  const { blocks } = split_parts(structure, filed_text);
  return join_parts(
    structure,
    map_blocks(structure, blocks, (part, body, address) =>
      part.kind === 'images'
        ? body.replace(/\]\((.+?)\)\s*$/gm, (_, path: string) => `](${o.link(path)})`)
        : part.kind === 'file'
          ? o.link(body)
          : part.kind === 'html'
            ? o.html_line(html_reference(body)!, address)
            : body,
    ),
  );
}
