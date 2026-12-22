/** What a package can hold, and the names that its types get in another home. */
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import { parse_avatar_choice, parse_colour } from '../../managers/avatars.ts';
import { is_new_skill_name } from '../../skills/logic.ts';
import { validate_workflow } from '../../tickets/logic/rules/workflow.ts';
import type { WorkerTypeDefinition } from '../../worker_types/contracts.ts';
import { definition_from_json, definition_to_json } from '../../worker_types/store.ts';
import type { Package, PackageText, PackageTicketType, PackageWorkerType } from '../contracts.ts';
import { SETUP_FILE } from './home.ts';
import { PACKAGE_MAX_BYTES, TEXT_LIMITS } from './summary.ts';

const TEXT_KEYS = [
  'title',
  'line',
  'how_it_works',
  'responsible_for',
  'goal',
  'instructions',
  'questions',
  'ticket_types',
] as const;
// Lowercase names in two folders cannot replace the files that Panels writes in a home.
const INSTRUCTION_PATH = /^(rules|howto)\/[a-z0-9][a-z0-9-]*\.md$/;

const fail = (message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlannerError('validation', message, detail);
};
const unknown_part = (part: string, place: string): never =>
  fail(
    `This Panels does not know the part "${part}" in ${place}. Nothing was dropped or changed. Update Panels, then try again.`,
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
  return clean;
}
function list(value: unknown, place: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${place} must be a list.`);
}

/** The whole record goes in. A part that this build does not know stops here, with its name. */
function worker_type(raw: unknown): PackageWorkerType {
  const label = is_record(raw) && typeof raw.label === 'string' ? raw.label : 'without a label';
  const place = `the type of Ticket "${label}"`;
  let definition: WorkerTypeDefinition;
  try {
    definition = definition_from_json(JSON.stringify(raw) ?? 'null');
    validate_workflow(definition, 'new');
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    const [part] = Array.isArray(error.detail.unknown) ? error.detail.unknown : [];
    if (typeof part === 'string') unknown_part(part, place);
    throw new PlannerError(error.code, `In ${place}: ${error.message}`, error.detail, {
      cause: error,
    });
  }
  for (const name of [definition.worker_type, definition.worker_profile.specialist_skill])
    if (!is_new_skill_name(name))
      fail(
        `In ${place}: the name "${name}" can hold only a to z, digits, hyphens and underscores.`,
      );
  return JSON.parse(definition_to_json(definition));
}
function ticket_type(raw: unknown, index: number): PackageTicketType {
  const place = `Type of Ticket ${index + 1}`;
  const value = parts(raw, ['line', 'definition'], place);
  return {
    line: text(value.line, `The line of ${place}`, TEXT_LIMITS.ticket_type_line),
    definition: worker_type(value.definition),
  };
}
function unique(names: string[], what: string): void {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) fail(`The package has two ${what} with the name "${twice}".`);
}
function text_parts(value: Record<string, unknown>): PackageText {
  const instructions = list(value.instructions, 'instructions').map((raw, index) => {
    const place = `Instruction ${index + 1}`;
    const part = parts(raw, ['title', 'path', 'text'], place);
    const path = text(part.path, `The path of ${place}`);
    if (!INSTRUCTION_PATH.test(path))
      fail(`The path "${path}" must be rules/NAME.md or howto/NAME.md, with a lowercase name.`);
    return {
      title: text(part.title, `The title of ${place}`, TEXT_LIMITS.instruction_title),
      path,
      text: text(part.text, `The text of ${place}`),
    };
  });
  const ticket_types = list(value.ticket_types, 'ticket_types').map(ticket_type);
  // Panels writes the questions in that file.
  if (instructions.some((part) => part.path === SETUP_FILE))
    fail(`The path "${SETUP_FILE}" is for the questions. Use another name.`);
  unique(
    instructions.map((part) => part.path),
    'instructions',
  );
  unique(
    ticket_types.map((type) => type.definition.worker_type),
    'types of Ticket',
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
    goal: text(value.goal, 'goal'),
    instructions,
    questions: list(value.questions, 'questions').map((question, index) =>
      text(question, `Question ${index + 1}`),
    ),
    ticket_types,
  };
}
function require_size(value: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(value) ?? '');
  if (bytes > PACKAGE_MAX_BYTES)
    fail(
      `The package has ${Math.ceil(bytes / 1024)} KB. The limit is ${PACKAGE_MAX_BYTES / 1024} KB.`,
    );
}
/** The draft of a Manager. Its look is not in it, because the look is the Manager's own. */
export function parse_package_text(raw: unknown): PackageText {
  require_size(raw);
  return text_parts(parts(raw, TEXT_KEYS, 'the package'));
}
export function parse_package(raw: unknown): Package {
  require_size(raw);
  const value = parts(raw, [...TEXT_KEYS, 'avatar', 'colour'], 'the package');
  const avatar = parse_avatar_choice(value.avatar);
  const colour = parse_colour(value.colour);
  if (!avatar || !colour) return fail('The package needs an avatar and a colour.');
  return { ...text_parts(value), avatar, colour };
}

/** The first free name after `name`: `coding`, `coding-2`, `coding-3`. */
function free_name(name: string, taken: ReadonlySet<string>): { name: string; number: number } {
  let number = 1;
  let candidate = name;
  while (taken.has(candidate)) candidate = `${name}-${++number}`;
  return { name: candidate, number };
}
/**
 * The person keeps their own types. A type of the package whose name is taken gets a free name,
 * and every mention of it in backticks changes too, so the new Manager uses its own type.
 */
export function with_free_names(
  source: Package,
  taken: { worker_types: ReadonlySet<string>; skills: ReadonlySet<string> },
): Package {
  const definitions = source.ticket_types.map((type) => type.definition);
  const worker_types = new Set([
    ...taken.worker_types,
    ...definitions.map((definition) => definition.worker_type),
  ]);
  const skills = new Set([
    ...taken.skills,
    ...definitions.map((definition) => definition.profile.specialist_skill),
  ]);
  const renamed = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const { worker_type: name, label, profile } of definitions) {
    if (taken.worker_types.has(name)) {
      const free = free_name(name, worker_types);
      worker_types.add(free.name);
      renamed.set(name, free.name);
      labels.set(name, `${label} ${free.number}`);
    }
    if (taken.skills.has(profile.specialist_skill)) {
      const free = free_name(profile.specialist_skill, skills);
      skills.add(free.name);
      renamed.set(profile.specialist_skill, free.name);
    }
  }
  if (!renamed.size) return source;
  // Names hold no character that JSON escapes, so the text of the whole package changes at once.
  const result = JSON.parse(
    JSON.stringify(source).replace(/`([a-z0-9_-]+)`/g, (mention, name: string) =>
      renamed.has(name) ? `\`${renamed.get(name)}\`` : mention,
    ),
  ) as Package;
  for (const { definition } of result.ticket_types) {
    const { worker_type: name, profile } = definition;
    definition.label = labels.get(name) ?? definition.label;
    definition.worker_type = renamed.get(name) ?? name;
    profile.specialist_skill = renamed.get(profile.specialist_skill) ?? profile.specialist_skill;
  }
  return result;
}
