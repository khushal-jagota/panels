/** Read one filing: put it over the last text, check it, and say everything that is wrong. */
import {
  is_one_text,
  type FiledParts,
  type PartValue,
  type PartValues,
  type ProposalPart,
  type ProposalStructure,
  type SimplePart,
} from './contracts.ts';
import { image_line, is_html, map_content, not_words, page_name } from './content.ts';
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

export interface ReferenceChange {
  /** Moves HTML that stands in a text beside it. Returns the name of its file. */
  readonly html: (html: string, name: string) => string;
  /** Null leaves the reference as it is. */
  readonly file: (reference: string, part: SimplePart, address: string) => string | null;
}
/** Every file and all HTML in one part. This is the one place that finds them. */
function change_part(
  part: SimplePart,
  body: string,
  address: string,
  change: ReferenceChange,
): string {
  const file = (reference: string) => change.file(reference, part, address);
  switch (part.kind) {
    case 'images':
      return body.replace(
        /\]\(<?(.+?)>?\)\s*$/gm,
        (whole, path: string) => `](${file(path) ?? path})`,
      );
    case 'file': {
      const path = file_reference(body);
      return body && (file(path) ?? path);
    }
    case 'html': {
      const path = html_reference(body);
      if (path !== null) return `@${file(path) ?? path}`;
      return is_html(body) ? `@${change.html(body, `${address}.html`)}` : body;
    }
    case 'anything': {
      let count = 0;
      return map_content(body, {
        html: (html) =>
          image_line(page_name(html), change.html(html, `${address}-${(count += 1)}.html`)),
        file,
      });
    }
    default:
      return body;
  }
}
/** The same for a whole text. A text with a mistake stays as it is, so the check can name it. */
export function change_references(
  structure: ProposalStructure,
  text: string,
  change: ReferenceChange,
): string {
  const { blocks, problems } = split_parts(structure, text);
  if (problems.length) return text;
  return join_parts(
    structure,
    map_blocks(structure, blocks, (part, body, address) =>
      change_part(part, body, address, change),
    ),
  );
}
/** The files that a filed text names. */
export function named_files(structure: ProposalStructure, text: string): string[] {
  const paths = new Set<string>();
  map_blocks(structure, split_parts(structure, text).blocks, (part, body, address) =>
    change_part(part, body, address, {
      html: (_html, name) => name,
      file: (reference) => (paths.add(reference), null),
    }),
  );
  return [...paths];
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
    /** Gives each file the path that it has in the filed text. */
    change: ReferenceChange;
    find: FindReference;
  },
): Filing {
  const sent = split_parts(structure, sent_text);
  if (!sent.blocks.size)
    return {
      refusal: `Not filed. This stage takes parts, and no === lines were found.\n\n${filing_instructions(structure)}`,
    };
  const of_html = (id: string) => structure.find((part) => part.id === id)?.kind === 'html';
  const problems: PartProblem[] = [...sent.problems];
  // A person can edit a text from before Text took only words.
  const before = new Set(o.edit && o.last !== null ? not_words(o.last) : []);
  const own = map_blocks(structure, sent.blocks, (part, body, address) => {
    const report = (what: string) =>
      void problems.push([address.replace(/\.(\d+)\./, ' $1, '), what]);
    if (part.kind === 'text')
      not_words(body)
        .filter((what) => !before.has(what))
        .forEach(report);
    return change_part(part, body, address, {
      html: o.change.html,
      file(reference) {
        const path = o.change.file(reference, part, address);
        const problem = part.kind === 'anything' && path !== null && o.find(path, part.kind);
        if (problem) report(problem);
        return path;
      },
    });
  });
  const last =
    o.last === null || is_one_text(structure) ? null : split_parts(structure, o.last).blocks;
  const stays = new Map([...(last ?? [])].filter(([id]) => !o.edit || of_html(id)));
  const merged = merge_parts(stays, own);
  const { values, problems: all } = read_parts(structure, merged, o.find);
  all.unshift(...problems);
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
  if (is_one_text(structure))
    return `File this stage with panels ticket propose, as one text on stdin. ${part_rule(structure[0]!)} ${structure[0]!.guidance}`.trim();
  return `File this stage with panels ticket propose, as one text on stdin. ${part_instructions(structure)}`;
}

/** What the Worker reads on a stage where it designs the card itself. */
export const CARD_INSTRUCTIONS = `**Design this proposal for its task. Do not file plain text out of habit.** First settle what the reader decides here and what they must see for that. Then read \`panels structure schema --for proposal\`. It says how to draw the card and how to file it with \`panels ticket propose --card\`. Draw the card that shows it fastest:

- **Options:** side by side, your pick marked, a button for each.
- **A plan or a change:** before and after, drawn.
- **A cause:** the steps from the cause to what the person saw, as a small picture.
- **A build:** the thing itself first, live or as a film or picture, large enough to judge.
- **Findings:** the few that matter, with the picture or number that proves them. Fold the rest.

In plain text, pictures stand together below the words. If a picture must stand beside its words, draw a card.

Look at it with \`panels structure preview\`, also on the phone, and correct it. Only a proposal of one to three sentences stays plain text.

The reader must see at once what this is and what they decide, and be done in about a minute. Use fewer words than plain text needs. No big blocks of text, no part that says nothing, nothing fixed while the page scrolls. Keep every open fault and doubt, and add no new claim or question.`;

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
    ...(structure.at(-1)?.kind === 'draft'
      ? [
          'The last message cannot go out any more. Save it again, also without a change, and file the new ID.',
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
      part.kind === 'html'
        ? o.html_line(html_reference(body)!, address)
        : change_part(part, body, address, { html: (_html, name) => name, file: o.link }),
    ),
  );
}
