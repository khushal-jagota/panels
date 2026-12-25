/** Read what an author writes on a stage: its structure and its design. Names every mistake at once. */
import { is_record } from '../../../core/records.ts';
import type { ItemsPart, PartValues, ProposalPart, StageDesign } from './contracts.ts';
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
  items: ['min', 'max', 'parts'],
};
const KINDS = Object.keys(KIND_KEYS);
const NOT_IN_ITEMS = ['items', 'anything'];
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

/**
 * The filled parts that the HTML of a design does not name. `flats.rent` is a part of an item.
 * A section alone shows a table or images, but not a text, because it can hold other words.
 */
export function parts_not_drawn(
  html: string,
  structure: ProposalStructure,
  values: PartValues,
): string[] {
  const drawn = new Set<string>();
  const items = new Map(structure.filter((part) => part.kind === 'items').map((p) => [p.id, p]));
  let inside: string | null = null;
  const marks = [...html.matchAll(TEMPLATE_MARK), ...html.matchAll(TEMPLATE_PART)];
  for (const mark of marks.sort((a, b) => a.index - b.index)) {
    const [sign, id] = mark[0].startsWith('<') ? ['', mark[1]!] : [mark[1]!, mark[2]!];
    if (items.has(id) && !inside && sign === '#') inside = id;
    else if (sign === '/' && id === inside) inside = null;
    else if (!sign || sign === '#') drawn.add(`${inside ? `${inside}.` : ''}${sign}${id}`);
  }
  const is_drawn = (part: ProposalPart, before: string) =>
    drawn.has(before + part.id) ||
    (['table', 'images'].includes(part.kind) && drawn.has(`${before}#${part.id}`));
  return structure.flatMap((part) => {
    const value = values[part.id];
    if (value === undefined || is_drawn(part, '')) return [];
    if (part.kind !== 'items') return [part.id];
    const filled = part.parts.filter((inner) =>
      (value as readonly PartValues[]).some((item) => item[inner.id] !== undefined),
    );
    return filled
      .filter((inner) => !is_drawn(inner, `${part.id}.`))
      .map((inner) => `${part.id}.${inner.id}`);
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
