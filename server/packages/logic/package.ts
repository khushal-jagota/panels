/** The list service bundles this file, so it must not reach the database or the machine. */
import { parse_setup } from './setup.ts';
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import { parse_avatar_choice, parse_colour } from '../../managers/logic/avatar_choice.ts';
import { is_new_skill_name } from '../../skills/new_name.ts';
import type { WorkerTypeDefinition } from '../../worker_types/contracts.ts';
import { validate_definition } from '../../worker_types/registry.ts';
import { definition_from_json, definition_to_json } from '../../worker_types/store.ts';
import type { Package, PackageText, PackageTicketType, PackageWorkerType } from '../contracts.ts';
import { SETUP_FILE } from './home.ts';
import {
  is_nested_too_deep,
  is_plain_line,
  NAME_MAX_LENGTH,
  PACKAGE_MAX_BYTES,
  PACKAGE_MAX_PARTS,
  PACKAGE_MAX_TICKET_TYPES,
  TEXT_LIMITS,
} from './limits.ts';

const TEXT_KEYS = [
  'title',
  'line',
  'how_it_works',
  'responsible_for',
  'instructions',
  'questions',
  'ticket_types',
] as const;
/** A new part can run something, as `command` does, so it must not pass here unseen. */
const STAGE_PARTS: readonly string[] = [
  'id',
  'label',
  'gating_field',
  'is_terminal',
  'ownership_mode',
  'instructions',
  'learned',
  'version',
  'review_questions',
  'structure',
  'design',
];
// Other paths could replace the router files of the home.
const INSTRUCTION_PATH = /^(?:rules|howto)\/([a-z0-9][a-z0-9-]*)\.md$/;

/** Text can hide in these. The joiners and the emoji sign are part of ordinary writing. */
const UNSEEN_CHARACTER = /(?![\u200C\u200D\uFE0F\t\n\r])[\p{Default_Ignorable_Code_Point}\p{Cc}]/u;

const fail = (message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlannerError('validation', message, detail);
};
const unknown_part = (part: string, place: string): never =>
  fail(
    `This Regular Staff installation cannot use the part "${part}" of a ready Manager, in ${place}. Nothing was dropped or changed. A newer version can support this part.`,
    { part },
  );
function parts(raw: unknown, keys: readonly string[], place: string): Record<string, unknown> {
  if (!is_record(raw)) return fail(`${place} must be an object with ${keys.join(', ')}.`);
  for (const key of Object.keys(raw)) if (!keys.includes(key)) unknown_part(key, place);
  for (const key of keys) if (!(key in raw)) fail(`${place} needs the part "${key}".`);
  return raw;
}
function text(value: unknown, place: string, limit?: number): string {
  if (typeof value !== 'string' || !value.trim()) return fail(`${place} must be text.`);
  const clean = value.trim();
  const length = [...clean].length;
  if (limit !== undefined && length > limit)
    fail(`${place} has ${length} characters. The limit is ${limit}.`);
  if (limit !== undefined && !is_plain_line(clean))
    fail(`${place} must be one line without control characters.`);
  return clean;
}
function list(value: unknown, place: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${place} must be a list.`);
}

/** Bound the work before the Worker type reader lists all valid IDs for each layout error. */
function check_proposal(stage: Record<string, unknown>, place: string, official: boolean): void {
  const name = typeof stage.label === 'string' ? stage.label : 'without a label';
  const where = `In ${place}, stage "${name}"`;
  function line(value: unknown, key: string) {
    if (
      typeof value === 'string' &&
      (!is_plain_line(value) || [...value].length > TEXT_LIMITS.proposal_line)
    )
      fail(
        `${where}: each ${key} must be one plain line of at most ${TEXT_LIMITS.proposal_line} characters.`,
      );
  }
  function id(value: unknown) {
    if (typeof value === 'string' && value.length > NAME_MAX_LENGTH)
      fail(`${where}: a part ID can have at most ${NAME_MAX_LENGTH} characters.`);
  }
  function group(parts: unknown) {
    if (!Array.isArray(parts)) return;
    if (parts.length > PACKAGE_MAX_PARTS)
      fail(`${where}: a stage or an items part can have at most ${PACKAGE_MAX_PARTS} parts.`);
    for (const part of parts) {
      if (!is_record(part)) continue;
      id(part.id);
      line(part.label, 'part label');
      line(part.unit, 'unit');
      if (Array.isArray(part.options)) for (const option of part.options) line(option, 'choice');
      if (Array.isArray(part.columns))
        for (const column of part.columns) line(column, 'column name');
      if (part.kind === 'items') group(part.parts);
    }
  }
  group(stage.structure);
  if (!is_record(stage.design)) return;
  if ('html' in stage.design && !official)
    fail(
      `In the draft copy of ${place}, remove the custom HTML design from the stage "${name}" to keep its proposal parts and use the standard card.`,
    );
  const layout = stage.design.layout;
  if (!Array.isArray(layout)) return;
  const limit = () =>
    fail(
      `${where}: a layout can have at most ${PACKAGE_MAX_PARTS} entries and name at most ${PACKAGE_MAX_PARTS} parts.`,
    );
  if (layout.length > PACKAGE_MAX_PARTS) limit();
  let count = 0;
  function reference(item: unknown) {
    if (++count > PACKAGE_MAX_PARTS) limit();
    id(is_record(item) ? item.part : item);
    if (is_record(item)) line(item.label, 'layout label');
  }
  for (const item of layout) {
    if (is_record(item) && Array.isArray(item.columns)) {
      if (item.columns.length > PACKAGE_MAX_PARTS) limit();
      for (const column of item.columns) {
        if (Array.isArray(column)) column.forEach(reference);
        else reference(column);
      }
    } else if (is_record(item) && 'fold' in item) {
      line(item.fold, 'fold title');
      if (Array.isArray(item.parts)) item.parts.forEach(reference);
    } else reference(item);
  }
}

function worker_type(raw: unknown, official: boolean): PackageWorkerType {
  const label = is_record(raw) && typeof raw.label === 'string' ? raw.label : 'without a label';
  const place = `the Worker type "${label}"`;
  if (is_record(raw) && Array.isArray(raw.stages))
    for (const stage of raw.stages) {
      if (!is_record(stage)) continue;
      for (const part of Object.keys(stage))
        if (!STAGE_PARTS.includes(part)) unknown_part(part, place);
      check_proposal(stage, place, official);
    }
  let definition: WorkerTypeDefinition;
  try {
    definition = definition_from_json(JSON.stringify(raw) ?? 'null', false);
    // The skill does not exist yet, so it counts as known.
    validate_definition(definition, 'new', new Set([definition.worker_profile.specialist_skill]));
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    const [part] = Array.isArray(error.detail.unknown) ? error.detail.unknown : [];
    if (typeof part === 'string') unknown_part(part, place);
    throw new PlannerError(error.code, `In ${place}: ${error.message}`, error.detail, {
      cause: error,
    });
  }
  for (const name of [definition.worker_type, definition.worker_profile.specialist_skill])
    if (!is_new_skill_name(name) || name.length > NAME_MAX_LENGTH)
      fail(
        `In ${place}: the name "${name}" can hold only a to z, digits, hyphens and underscores, and at most ${NAME_MAX_LENGTH} characters.`,
      );
  text(definition.label, `The label of ${place}`, TEXT_LIMITS.ticket_type_label);
  // An agent gets these too, and the page of a package shows only the label of a stage.
  for (const stage of definition.stages) {
    text(stage.label, `The label of a stage of ${place}`, TEXT_LIMITS.stage_label);
    for (const name of [stage.id, stage.gating_field ?? 'none'])
      if (!/^[a-z0-9_-]+$/.test(name) || name.length > NAME_MAX_LENGTH)
        fail(
          `In ${place}: the stage "${stage.label}" has an ID that can hold only a to z, digits, hyphens and underscores, and at most ${NAME_MAX_LENGTH} characters.`,
        );
    const field = definition.fields.find(({ id }) => id === stage.gating_field);
    if (field && field.label !== stage.label)
      fail(
        `In ${place}: the result of the stage "${stage.label}" has another label, "${field.label}". A person does not see it. Give both the same label.`,
      );
  }
  return JSON.parse(
    definition_to_json({
      ...definition,
      worker_profile: { ...definition.worker_profile, default_account_id: undefined },
    }),
  );
}
function ticket_type(raw: unknown, index: number, official: boolean): PackageTicketType {
  const place = `Worker type ${index + 1}`;
  const value = parts(raw, ['line', 'definition'], place);
  return {
    line: text(value.line, `The line of ${place}`, TEXT_LIMITS.ticket_type_line),
    definition: worker_type(value.definition, official),
  };
}
function unique(names: string[], what: string): void {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) fail(`The ready Manager has two ${what} with the name "${twice}".`);
}
function text_parts(value: Record<string, unknown>, official: boolean): PackageText {
  const instructions = list(value.instructions, 'instructions').map((raw, index) => {
    const place = `Instruction ${index + 1}`;
    const part = parts(raw, ['title', 'path', 'text'], place);
    const path = text(part.path, `The path of ${place}`);
    const name = INSTRUCTION_PATH.exec(path)?.[1];
    if (!name || name.length > NAME_MAX_LENGTH)
      fail(
        `The path "${path}" must be rules/NAME.md or howto/NAME.md, with a lowercase name of at most ${NAME_MAX_LENGTH} characters.`,
      );
    return {
      title: text(part.title, `The title of ${place}`, TEXT_LIMITS.instruction_title),
      path,
      text: text(part.text, `The text of ${place}`),
    };
  });
  const types = list(value.ticket_types, 'ticket_types');
  if (types.length > PACKAGE_MAX_TICKET_TYPES)
    fail(
      `The ready Manager has ${types.length} Worker types. The limit is ${PACKAGE_MAX_TICKET_TYPES}.`,
    );
  const ticket_types = types.map((type, index) => ticket_type(type, index, official));
  if (instructions.some((part) => part.path === SETUP_FILE))
    fail(`The path "${SETUP_FILE}" is for the questions. Use another name.`);
  unique(
    instructions.map((part) => part.path),
    'instructions',
  );
  unique(
    ticket_types.map((type) => type.definition.worker_type),
    'Worker types',
  );
  unique(
    ticket_types.map((type) => type.definition.profile.specialist_skill),
    'skills',
  );
  return {
    title: text(value.title, 'title', TEXT_LIMITS.title),
    line: text(value.line, 'line', TEXT_LIMITS.line),
    how_it_works: text(value.how_it_works, 'how_it_works', TEXT_LIMITS.how_it_works),
    responsible_for: text(value.responsible_for, 'responsible_for', TEXT_LIMITS.responsible_for),
    instructions,
    questions: list(value.questions, 'questions').map((question, index) =>
      text(question, `Question ${index + 1}`),
    ),
    ticket_types,
  };
}
function require_seen_characters(value: unknown): void {
  if (typeof value === 'string') {
    const unseen = UNSEEN_CHARACTER.exec(value);
    if (unseen)
      fail(
        `The ready Manager’s text has an invisible character, U+${unseen[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}, near "${value.slice(Math.max(0, unseen.index - 20), unseen.index)}". Remove it.`,
      );
  } else if (typeof value === 'object' && value !== null)
    Object.entries(value).forEach((entry) => entry.forEach(require_seen_characters));
}
function require_size(value: unknown): void {
  if (is_nested_too_deep(value)) fail('The ready Manager’s data has too many nested levels.');
  const bytes = Buffer.byteLength(JSON.stringify(value) ?? '');
  if (bytes > PACKAGE_MAX_BYTES)
    fail(
      `The ready Manager’s data uses ${Math.ceil(bytes / 1024)} KB. The limit is ${PACKAGE_MAX_BYTES / 1024} KB.`,
    );
}
export function parse_package_text(raw: unknown, catalog: ReadonlySet<string>): PackageText {
  require_size(raw);
  require_seen_characters(raw);
  const optional = is_record(raw) ? ['connections', 'scripts'].filter((key) => key in raw) : [];
  const value = parts(raw, [...TEXT_KEYS, ...optional], 'the ready Manager');
  return { ...text_parts(value, false), ...parse_setup(value, catalog, true) };
}
/** Only an official package can hold a card with its own HTML. */
export function parse_package(
  raw: unknown,
  official = false,
  catalog?: ReadonlySet<string>,
): Package {
  require_size(raw);
  require_seen_characters(raw);
  const optional =
    catalog && is_record(raw) ? ['connections', 'scripts'].filter((key) => key in raw) : [];
  const value = parts(raw, [...TEXT_KEYS, 'avatar', 'colour', ...optional], 'the ready Manager');
  const avatar = parse_avatar_choice(value.avatar);
  const colour = parse_colour(value.colour);
  if (!avatar || !colour) return fail('The ready Manager needs an avatar and a color.');
  return {
    ...text_parts(value, official),
    ...(catalog && parse_setup(value, catalog)),
    avatar,
    colour,
  };
}
