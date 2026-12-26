/** Read what an author writes on a stage: its structure and its design. Names every mistake at once. */
import { is_record } from '../../../core/records.ts';
import type { ItemsPart, PartValue, PartValues, ProposalPart, StageDesign } from './contracts.ts';
import { DESIGN_LIMIT_BYTES, type ProposalStructure } from './contracts.ts';
import type { PartProblem } from './text.ts';

const KIND_KEYS: Record<ProposalPart['kind'], readonly string[]> = {
  text: ['max_characters'],
  number: ['unit'],
  choice: ['options'],
  table: ['columns'],
  images: ['min', 'max'],
  file: [],
  html: [],
  anything: [],
  draft: [],
  items: ['min', 'max', 'parts'],
};
const KINDS = Object.keys(KIND_KEYS);
const NOT_IN_ITEMS = ['items', 'anything', 'draft'];
const PART_KEYS = ['id', 'kind', 'label', 'guidance', 'optional'];
/** The arrangements of the standard look, by kind. */
const ARRANGEMENTS: Partial<Record<ProposalPart['kind'], readonly string[]>> = {
  images: ['strip', 'grid'],
  items: ['strip', 'stack'],
};
type Report = (where: string, what: string) => void;

const is_text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const one_of = (values: readonly string[]) => `Use one of: ${values.join(', ')}.`;
function unknown_keys(value: object, allowed: readonly string[], where: string, report: Report) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) report(where, `"${key}" is not a key here. ${one_of(allowed)}`);
}

/** A page in one of these parts can hold a form, also inside items. */
const can_take_answers = (parts: readonly unknown[]): boolean =>
  parts.some(
    (part) =>
      is_record(part) &&
      (part.kind === 'html' ||
        part.kind === 'anything' ||
        (Array.isArray(part.parts) && can_take_answers(part.parts))),
  );

function read_parts(raw: unknown, where: string, inside_items: boolean, report: Report) {
  if (!Array.isArray(raw) || !raw.length) return report(where, 'must be a list of parts.');
  const seen = new Set<string>();
  raw.forEach((part: unknown, index) => {
    if (!is_record(part)) return report(`${where} ${index + 1}`, 'must be an object.');
    const at = is_text(part.id) ? `${where}.${part.id}` : `${where} ${index + 1}`;
    // The same letters as a heading in the filed text.
    if (typeof part.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(part.id))
      report(at, 'needs an id of letters, digits, "_" and "-", for example "reason".');
    else if (Object.hasOwn(Object.prototype, part.id))
      report(at, 'this id is reserved. Choose another id.');
    else if (seen.has(part.id)) report(at, 'is there twice. Give each part its own id.');
    else seen.add(part.id);
    for (const key of ['label', 'guidance'])
      if (!is_text(part[key])) report(at, `needs a ${key} with text.`);
    if (part.optional !== undefined && typeof part.optional !== 'boolean')
      report(at, 'optional must be true or false.');
    const kind = part.kind as ProposalPart['kind'];
    const kinds = KINDS.filter((name) => !inside_items || !NOT_IN_ITEMS.includes(name));
    if (!kinds.includes(kind)) {
      return report(at, `needs a kind. ${one_of(kinds)}`);
    }
    unknown_keys(part, [...PART_KEYS, ...KIND_KEYS[kind]], at, report);
    const { min, max } = part;
    for (const key of ['max_characters', 'min', 'max'])
      if (part[key] !== undefined && !(Number.isInteger(part[key]) && (part[key] as number) > 0))
        report(at, `${key} must be a whole number above 0.`);
    if (typeof min === 'number' && typeof max === 'number' && min > max)
      report(at, `min ${min} is more than max ${max}.`);
    if (part.unit !== undefined && !is_text(part.unit)) report(at, 'unit must be text.');
    for (const [key, least] of [
      ['options', 2],
      ['columns', 1],
    ] as const) {
      const names = part[key];
      if (!KIND_KEYS[kind].includes(key)) continue;
      if (!Array.isArray(names) || names.length < least || !names.every(is_text))
        report(at, `needs ${key}: a list of ${least} or more texts.`);
      else if (names.some((name) => name.includes('|')) || new Set(names).size < names.length)
        report(at, `${key} must be different texts without "|".`);
    }
    if (kind === 'draft') {
      if (index < raw.length - 1 || part.optional)
        report(at, 'must be the last part of its stage, and not optional.');
      // The User could choose something on the card that the message does not say.
      if (can_take_answers(raw))
        report(at, 'cannot stand beside a part of the kind html or anything, also inside items.');
    }
    if (kind === 'items') read_parts(part.parts, `${at}.parts`, true, report);
  });
}

function read_layout(raw: unknown, structure: ProposalStructure, report: Report) {
  if (!Array.isArray(raw)) return report('design.layout', 'must be a list.');
  const parts = new Map(structure.map((part) => [part.id, part]));
  const named = new Set<string>();
  const read_part = (item: unknown, where: string) => {
    const value = typeof item === 'string' ? { part: item } : item;
    if (!is_record(value) || typeof value.part !== 'string')
      return report(where, 'must be a part id, or {"part": "id"}.');
    const part = parts.get(value.part);
    if (!part) return report(where, `"${value.part}" is not a part. ${one_of([...parts.keys()])}`);
    if (named.has(part.id)) report(where, `"${part.id}" is there twice.`);
    named.add(part.id);
    unknown_keys(value, ['part', 'as', 'label'], where, report);
    const ways = ARRANGEMENTS[part.kind];
    if (value.as !== undefined && !ways?.includes(value.as as string))
      report(where, ways ? `as: ${one_of(ways)}` : `"as" is only for images and items.`);
    if (value.label !== undefined && value.label !== false && !is_text(value.label))
      report(where, 'label must be false or text.');
  };
  raw.forEach((item: unknown, index) => {
    const where = `design.layout ${index + 1}`;
    if (is_record(item) && 'columns' in item) {
      unknown_keys(item, ['columns'], where, report);
      if (!Array.isArray(item.columns) || item.columns.length < 2)
        return report(where, 'columns must be a list of two or more.');
      for (const column of item.columns)
        for (const part of Array.isArray(column) ? column : [column]) read_part(part, where);
    } else if (is_record(item) && 'fold' in item) {
      unknown_keys(item, ['fold', 'parts'], where, report);
      if (!is_text(item.fold)) report(where, 'fold must be the text of its line.');
      if (!Array.isArray(item.parts) || !item.parts.length)
        return report(where, 'needs parts: the parts inside the fold.');
      for (const part of item.parts) read_part(part, where);
    } else read_part(item, where);
  });
}

/** `{{#id}}`, `{{^id}}`, `{{/id}}` and `{{id}}` in the HTML of a design. */
export const TEMPLATE_MARK = /\{\{\s*([#^/]?)\s*([^{}]+?)\s*\}\}/g;
export const TEMPLATE_PART = /<part\s+name=["']?([\w-]+)["']?\s*(?:\/>|>\s*<\/part>)/g;
/** The names that a section of a part gives to the HTML inside it. */
export function section_names(part: ProposalPart): readonly string[] {
  switch (part.kind) {
    case 'images':
      return ['file', 'caption', 'number'];
    case 'table':
      return [...part.columns, 'number'];
    case 'items':
      return [...part.parts.map((inner) => inner.id), 'number'];
    default:
      return [part.id];
  }
}
function read_template(html: string, structure: ProposalStructure, report: Report) {
  const where = 'design.html';
  const top = new Map(structure.map((part) => [part.id, part]));
  type Scope = { id: string; parts: ReadonlyMap<string, ProposalPart>; names: ReadonlySet<string> };
  const scopes: Scope[] = [{ id: '', parts: top, names: new Set(top.keys()) }];
  const marks = [...html.matchAll(TEMPLATE_MARK), ...html.matchAll(TEMPLATE_PART)];
  for (const mark of marks.sort((a, b) => a.index - b.index)) {
    const scope = scopes.at(-1)!;
    const is_part = mark[0].startsWith('<');
    const [sign, id] = is_part ? ['', mark[1]!] : [mark[1]!, mark[2]!];
    if (sign === '/') {
      if (scopes.length > 1 && scope.id === id) scopes.pop();
      else report(where, `${mark[0]} closes nothing that is open.`);
      continue;
    }
    const known = is_part ? scope.parts.has(id) : scope.names.has(id);
    if (!known)
      report(
        where,
        `${mark[0]} is not a name here. ${one_of([...(is_part ? scope.parts.keys() : scope.names)])}`,
      );
    if (!sign) continue;
    const part = scope.parts.get(id);
    const inner = sign === '#' && part?.kind === 'items' ? (part as ItemsPart).parts : null;
    scopes.push({
      id,
      parts: inner ? new Map(inner.map((q) => [q.id, q])) : scope.parts,
      names: new Set([
        ...(inner ? [] : scope.names),
        ...(sign === '#' && part ? section_names(part) : []),
      ]),
    });
  }
  for (const { id } of scopes.slice(1)) report(where, `{{#${id}}} is not closed. Add {{/${id}}}.`);
}

interface Mark {
  readonly sign: string;
  readonly id: string;
  readonly is_part: boolean;
  /** In a comment, or in the `alt` of a picture. The reader sees neither. */
  readonly is_unseen: boolean;
}
function read_marks(html: string): Mark[] {
  const unseen = [...html.matchAll(/<!--[^]*?(?:-->|$)|\salt\s*=\s*(?:"[^"]*"|'[^']*')/gi)].map(
    ({ index, 0: text }) => [index, index + text.length] as const,
  );
  return [...html.matchAll(TEMPLATE_MARK), ...html.matchAll(TEMPLATE_PART)]
    .sort((a, b) => a.index - b.index)
    .map((mark) => {
      const is_part = mark[0].startsWith('<');
      return {
        sign: is_part ? '' : mark[1]!,
        id: is_part ? mark[1]! : mark[2]!,
        is_part,
        is_unseen: unseen.some(([from, to]) => from < mark.index && mark.index < to),
      };
    });
}

/** The kinds that `{{id}}` alone can show. The card leaves it empty for the others. */
const SHOWN_BY_A_NAME: readonly ProposalPart['kind'][] = ['text', 'number', 'choice', 'file'];

const standard_look = (part: ProposalPart) => `<part name="${part.id}"></part>`;
/** What to write in the HTML, so that the card shows a part. */
function how_to_show(part: ProposalPart, names: readonly string[]): string {
  if (SHOWN_BY_A_NAME.includes(part.kind)) return `{{${part.id}}}`;
  if (!names.length) return standard_look(part);
  const inside = names.map((name) =>
    name === 'file' && part.kind === 'images' ? '<img src="{{file}}">' : `{{${name}}}`,
  );
  return `{{#${part.id}}} ${inside.join(' ')} {{/${part.id}}} or ${standard_look(part)}`;
}

/** The rows of a table or the pictures: what each one holds, by the name that shows it. */
function named_rows(part: ProposalPart, value: PartValue): Readonly<Record<string, string>>[] {
  if (part.kind === 'table')
    return (value as readonly (readonly string[])[]).map((row) =>
      Object.fromEntries(part.columns.map((name, cell) => [name, row[cell] ?? ''])),
    );
  if (part.kind === 'images')
    return (value as readonly { caption: string; path: string }[]).map(({ caption, path }) => ({
      file: path,
      caption,
    }));
  return [];
}

/**
 * The filled parts that the HTML of a design does not show, each with what to write.
 * `flats.rent` is a part of an item, and `costs.Price` a column of a table. It follows the same rules as `fillDesign` in the web app.
 */
export function parts_not_drawn(
  html: string,
  structure: ProposalStructure,
  values: PartValues,
): string[] {
  return missing_parts(read_marks(html), structure, values).map(
    ([id, write]) => `${id} (write ${write})`,
  );
}

function missing_parts(
  marks: readonly Mark[],
  parts: ProposalStructure,
  values: PartValues,
): [id: string, write: string][] {
  const drawn = new Set<string>();
  const in_items = new Map<string, Mark[]>();
  const key = (part_id: string, row: number, name: string) => JSON.stringify([part_id, row, name]);
  /** `names` come from the rows and the pictures around the marks. */
  type Names = ReadonlyMap<string, { readonly key: string; readonly is_filled: boolean }>;
  const read = (some: readonly Mark[], names: Names) => {
    for (let at = 0; at < some.length; at++) {
      const { sign, id, is_part, is_unseen } = some[at]!;
      const part = parts.find((one) => one.id === id);
      if (!sign) {
        if (is_unseen) continue;
        if (!is_part && names.has(id)) drawn.add(names.get(id)!.key);
        else if (part && (is_part || SHOWN_BY_A_NAME.includes(part.kind))) drawn.add(id);
        continue;
      }
      const from = at + 1;
      for (let depth = 1; depth && ++at < some.length;)
        if (some[at]!.sign) depth += some[at]!.sign === '/' ? -1 : 1;
      const inside = some.slice(from, at);
      const is_filled = values[id] !== undefined || !!names.get(id)?.is_filled;
      if (is_filled !== (sign === '#')) continue;
      if (sign === '#' && part?.kind === 'items')
        in_items.set(id, [...(in_items.get(id) ?? []), ...inside]);
      else if (sign === '#' && (part?.kind === 'table' || part?.kind === 'images')) {
        named_rows(part, values[id]!).forEach((row, number) => {
          const own = Object.entries({ ...row, number: `${number + 1}` }).map(
            ([name, text]) =>
              // The number of a row takes the place of a column with the same name.
              [
                name,
                { key: name === 'number' ? '' : key(id, number, name), is_filled: !!text },
              ] as const,
          );
          read(inside, new Map([...names, ...own]));
        });
      } else read(inside, names);
    }
  };
  read(marks, new Map());
  return parts.flatMap((part): [string, string][] => {
    const value = values[part.id];
    if (value === undefined || drawn.has(part.id)) return [];
    if (part.kind === 'table' || part.kind === 'images') {
      const rows = named_rows(part, value);
      const filled = Object.keys(rows[0] ?? {}).filter((name) => rows.some((row) => row[name]));
      const hidden = filled.filter((name) =>
        rows.some((row, number) => row[name] && !drawn.has(key(part.id, number, name))),
      );
      if (filled.length && hidden.length === filled.length)
        return [[part.id, how_to_show(part, filled)]];
      return hidden.map((name) => [`${part.id}.${name}`, how_to_show(part, [name])]);
    }
    if (part.kind !== 'items') return [[part.id, how_to_show(part, [])]];
    const missing = (value as readonly PartValues[]).flatMap((item) =>
      missing_parts(in_items.get(part.id) ?? [], part.parts, item),
    );
    return [...new Map(missing)].map(([id, write]) => [
      `${part.id}.${id}`,
      `{{#${part.id}}} ${write} {{/${part.id}}}`,
    ]);
  });
}

const TAG_REST = `(?:"[^"]*"|'[^']*'|[^'"<>])*>`;
/** Comments first, so that a script inside one does not count. */
const CODE_PLACES = new RegExp(
  `<!--[\\s\\S]*?(?:-->|$)|(<script\\b${TAG_REST})([\\s\\S]*?)(?:</script|$)|(<[a-z]${TAG_REST})`,
  'gi',
);
/** The marks that would put a value into code: in a script, or in an attribute such as onclick. */
function marks_in_code(html: string): string[] {
  const code: string[] = [];
  for (const [, script_tag, script, tag] of html.matchAll(CODE_PLACES)) {
    if (script) code.push(script);
    for (const [, name, value] of (script_tag ?? tag ?? '').matchAll(
      /([^\s"'=<>/]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/g,
    ))
      if (/(?:^|\}\})on[a-z]+$/i.test(name!)) code.push(value!);
  }
  const marks = code.flatMap((text) => [
    ...[...text.matchAll(TEMPLATE_MARK)].filter(([, sign]) => !sign),
    ...text.matchAll(TEMPLATE_PART),
  ]);
  return [...new Set(marks.map(([mark]) => mark))];
}

/** What the browser would load from another place. A link that the reader opens is not one. */
function loaded_addresses(html: string): string[] {
  const found = [
    ...html.matchAll(/<(?!a\b)[a-z][^>]*?\s(?:src|poster|data|href)\s*=\s*(["']?)([^"'\s>]+)\1/gi),
    ...html.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi),
    ...html.matchAll(/@import\s+(["'])([^"']+)\1/gi),
  ].map((match) => match[2]!.trim());
  return [...new Set(found)].filter((address) => !/^(data:|#|\{\{)/i.test(address));
}

const SHA256 = /^[0-9a-f]{64}$/;
/** True when a design names HTML that Panels already keeps. */
export const names_saved_design = (html: string) => SHA256.test(html);

function read_design(raw: unknown, structure: ProposalStructure, report: Report) {
  if (structure.at(-1)?.kind === 'draft')
    return report('design', 'A message that the User sends has its own look.');
  if (!is_record(raw) || Object.keys(raw).length !== 1 || !('layout' in raw || 'html' in raw))
    return report('design', 'must be {"layout": [...]} or {"html": "@card.html"}.');
  if ('layout' in raw) return read_layout(raw.layout, structure, report);
  const { html } = raw;
  if (structure.some((part) => part.kind === 'anything'))
    return report('design.html', 'cannot draw a part of the kind "anything". Use a layout.');
  if (!is_text(html)) return report('design.html', 'must be HTML, or a file: "@card.html".');
  if (names_saved_design(html)) return;
  if (/^@\S.*$/.test(html.trim()))
    return report('design.html', `${html} was not found. Put the file beside your JSON file.`);
  if (!/<[a-z!]/i.test(html)) return report('design.html', 'holds no HTML.');
  const bytes = new TextEncoder().encode(html).length;
  if (bytes > DESIGN_LIMIT_BYTES)
    report(
      'design.html',
      `has ${Math.ceil(bytes / 1024)} KB. The limit is ${DESIGN_LIMIT_BYTES / 1024} KB. Make the pictures inside it smaller.`,
    );
  for (const address of loaded_addresses(html))
    report(
      'design.html',
      `needs ${address}. Put pictures beside the HTML file, and everything else inside it.`,
    );
  for (const mark of marks_in_code(html))
    report(
      'design.html',
      `has ${mark} in a script or in an attribute such as onclick. ${
        mark.startsWith('<')
          ? 'Put it in the HTML around the script.'
          : `Put it in a data- attribute, such as data-value="${mark}", and read that attribute in the script.`
      }`,
    );
  read_template(html, structure, report);
}

/** The Worker designs each card. The author says no more about the look. */
const is_by_worker = (design: unknown) =>
  is_record(design) && design.by === 'worker' && Object.keys(design).length === 1;

/** What a Worker sends to design one proposal. A key that it leaves out stays as it is. */
export interface WorkerCard extends Omit<StageSettings, 'design'> {
  /** Null is the standard look. */
  readonly design?: StageDesign | null;
}
export function read_worker_card(
  raw: unknown,
  /** The parts that the author gave the stage, or that an earlier proposal brought. */
  now: { readonly structure?: ProposalStructure; readonly parts_are_fixed: boolean },
): { card: WorkerCard; problems: readonly PartProblem[] } {
  const problems: PartProblem[] = [];
  const report: Report = (where, what) => void problems.push([where, what]);
  if (!is_record(raw)) report('card', 'must be an object.');
  const card = (is_record(raw) ? raw : {}) as WorkerCard;
  unknown_keys(card, ['structure', 'design'], 'card', report);
  const structure = card.structure ?? now.structure;
  if (card.structure !== undefined && now.parts_are_fixed)
    report('structure', 'this Stage has its own parts. Send only a design.');
  else if (!structure) report('structure', 'is missing. This Stage has no parts, so bring them.');
  else if (card.structure !== undefined) read_parts(structure, 'structure', false, report);
  // Only the User can review a message that goes out, so the author of the Stage asks for it.
  if (
    Array.isArray(card.structure) &&
    card.structure.some((part) => is_record(part) && part.kind === 'draft')
  )
    report('structure', 'cannot hold the kind draft. Only the author of the Stage can ask for it.');
  if (!problems.length && card.design != null) read_design(card.design, structure!, report);
  return { card, problems };
}

export interface StageSettings {
  readonly structure?: ProposalStructure;
  readonly design?: StageDesign;
}
/** The problems name their key, so that an author can find it. */
export function read_stage_settings(raw: {
  readonly structure?: unknown;
  readonly design?: unknown;
}): { settings: StageSettings; problems: readonly PartProblem[] } {
  const problems: PartProblem[] = [];
  const report: Report = (where, what) => void problems.push([where, what]);
  const { structure, design } = raw;
  if (structure !== undefined) read_parts(structure, 'structure', false, report);
  if (design !== undefined && !is_by_worker(design)) {
    if (structure === undefined) report('design', 'needs a structure on the same stage.');
    // The names in a design mean nothing while the parts have mistakes.
    else if (!problems.length) read_design(design, structure as ProposalStructure, report);
  }
  return { settings: raw as StageSettings, problems };
}
