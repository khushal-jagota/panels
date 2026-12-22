/**
 * The names that the types of a package get in another home. The person keeps their own types. A
 * type whose name is taken gets a number, also in every mention of it in backticks.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Package, PackageWorkerType } from '../contracts.ts';

export interface HomeNames {
  /** The types of this home. */
  types: ReadonlyMap<string, PackageWorkerType>;
  /** Names that no new type can have, also those of retired types. */
  taken_types: ReadonlySet<string>;
  taken_skills: ReadonlySet<string>;
}
interface NewNames {
  types: Map<string, string>;
  skills: Map<string, string>;
}
/** The model is only a suggestion, so it does not make two types different. */
function without_model({ profile, ...record }: PackageWorkerType) {
  const { specialist_skill, toolset_profile } = profile;
  return { ...record, profile: { specialist_skill, toolset_profile } };
}
/** `coding-2` is `coding` with a number. Null if it is another name. */
function number_of(name: string, base: string): number | null {
  if (name === base) return 1;
  const number = name.startsWith(`${base}-`) ? name.slice(base.length + 1) : '';
  return /^[1-9][0-9]*$/.test(number) ? Number(number) : null;
}
/** The same record without the numbers that an earlier Add can give. */
function unnumbered(record: PackageWorkerType, base: PackageWorkerType) {
  const text = JSON.stringify(without_model(record)).replace(/`([a-z0-9_-]+?)-[0-9]+`/g, '`$1`');
  return {
    ...(JSON.parse(text) as object),
    worker_type: base.worker_type,
    label: record.label.replace(/ [0-9]+$/, ''),
    profile: null,
  };
}
function free_name(name: string, used: ReadonlySet<string>): string {
  let candidate = name;
  for (let number = 2; used.has(candidate); number++) candidate = `${name}-${number}`;
  return candidate;
}
function names_for(source: Package, home: HomeNames, reused: ReadonlyMap<string, string>) {
  const definitions = source.ticket_types.map((type) => type.definition);
  const result: NewNames = { types: new Map(), skills: new Map() };
  const own_types = definitions.map((definition) => definition.worker_type);
  const own_skills = definitions.map((definition) => definition.profile.specialist_skill);
  const used_types = new Set([...home.taken_types, ...own_types]);
  const used_skills = new Set([...home.taken_skills, ...own_skills]);
  for (const { worker_type: name, profile } of definitions) {
    const own = reused.get(name);
    const skill = profile.specialist_skill;
    if (own !== undefined) {
      result.types.set(name, own);
      result.skills.set(skill, home.types.get(own)!.profile.specialist_skill);
      continue;
    }
    if (home.taken_types.has(name)) result.types.set(name, free_name(name, used_types));
    if (home.taken_skills.has(skill)) result.skills.set(skill, free_name(skill, used_skills));
    used_types.add(result.types.get(name) ?? name);
    used_skills.add(result.skills.get(skill) ?? skill);
  }
  return result;
}
function with_names(source: Package, names: NewNames): Package {
  const own_types = new Set(source.ticket_types.map((type) => type.definition.worker_type));
  // A type and a skill can share a name. Then the mention is the type.
  const mentioned = (name: string) =>
    own_types.has(name) ? (names.types.get(name) ?? name) : (names.skills.get(name) ?? name);
  // Names hold no character that JSON escapes, so the text of the whole package changes at once.
  const result = JSON.parse(
    JSON.stringify(source).replace(
      /`([a-z0-9_-]+)`/g,
      (_mention, name: string) => `\`${mentioned(name)}\``,
    ),
  ) as Package;
  for (const { definition } of result.ticket_types) {
    const { worker_type: name, profile } = definition;
    const next = names.types.get(name) ?? name;
    const number = number_of(next, name)!;
    definition.worker_type = next;
    if (number > 1) definition.label = `${definition.label} ${number}`;
    profile.specialist_skill =
      names.skills.get(profile.specialist_skill) ?? profile.specialist_skill;
  }
  return result;
}
/** A type that is already here from an earlier Add is used again, so Add makes no second copy. */
export function fit_names(
  source: Package,
  home: HomeNames,
): { fitted: Package; reused: ReadonlySet<string> } {
  const reused = new Map<string, string>();
  for (const { definition } of source.ticket_types) {
    const wanted = unnumbered(definition, definition);
    const own = [...home.types.values()].find(
      (type) =>
        number_of(type.worker_type, definition.worker_type) !== null &&
        ![...reused.values()].includes(type.worker_type) &&
        isDeepStrictEqual(unnumbered(type, definition), wanted),
    );
    if (own) reused.set(definition.worker_type, own.worker_type);
  }
  // Each type that stays must be exactly what the package needs, also in the types that it names.
  for (;;) {
    const fitted = with_names(source, names_for(source, home, reused));
    const index = fitted.ticket_types.findIndex(({ definition }, at) => {
      const own = reused.get(source.ticket_types[at]!.definition.worker_type);
      return (
        own !== undefined &&
        !isDeepStrictEqual(without_model(home.types.get(own)!), without_model(definition))
      );
    });
    if (index === -1) return { fitted, reused: new Set(reused.values()) };
    reused.delete(source.ticket_types[index]!.definition.worker_type);
  }
}
