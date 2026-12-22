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
const MENTION = /`([a-z0-9_-]+)`/g;
/** The record without the names that an earlier Add can change. */
function without_names(record: PackageWorkerType) {
  const { worker_type: _type, label: _label, profile, ...rest } = without_model(record);
  const text = JSON.stringify(rest).replace(/`([a-z0-9_-]+?)(-[0-9]+)?`/g, '`$1`');
  return { ...(JSON.parse(text) as object), toolset_profile: profile.toolset_profile };
}
const mentions = (record: PackageWorkerType) =>
  Array.from(JSON.stringify(record).matchAll(MENTION), (match) => match[1]!);
const numbered_label = (label: string, number: number) =>
  number > 1 ? `${label} ${number}` : label;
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
    JSON.stringify(source).replace(MENTION, (_mention, name: string) => `\`${mentioned(name)}\``),
  ) as Package;
  for (const { definition } of result.ticket_types) {
    const { worker_type: name, profile } = definition;
    const next = names.types.get(name) ?? name;
    const number = number_of(next, name)!;
    definition.worker_type = next;
    definition.label = numbered_label(definition.label, number);
    profile.specialist_skill =
      names.skills.get(profile.specialist_skill) ?? profile.specialist_skill;
  }
  return result;
}
/** An earlier Add could have saved this type of the home for this type of the package. */
function can_be(own: PackageWorkerType, wanted: PackageWorkerType): boolean {
  const number = number_of(own.worker_type, wanted.worker_type);
  return (
    number !== null &&
    own.label === numbered_label(wanted.label, number) &&
    number_of(own.profile.specialist_skill, wanted.profile.specialist_skill) !== null &&
    isDeepStrictEqual(without_names(own), without_names(wanted))
  );
}
/**
 * Which types of the home the package can use again. A type that names another one needs exactly
 * that one, so its own text says which partner belongs to it. Copies then cannot pile up, also if
 * the types name each other and the person edited one of them.
 */
function types_to_reuse(source: Package, home: HomeNames): Map<string, string> {
  const wanted = new Map(
    source.ticket_types.map(({ definition }) => [definition.worker_type, definition]),
  );
  const owner_of_skill = new Map(
    [...wanted.values()].map((type) => [type.profile.specialist_skill, type.worker_type]),
  );
  /** Add this pair and every pair that its text needs. Null if one of them does not fit. */
  const with_partners = (
    chosen: ReadonlyMap<string, string>,
    first: readonly [name: string, own: string],
  ): Map<string, string> | null => {
    const result = new Map(chosen);
    const pairs = [first];
    for (const [name, own_name] of pairs) {
      if (result.get(name) === own_name) continue;
      const own = home.types.get(own_name);
      if (result.has(name) || [...result.values()].includes(own_name)) return null;
      if (!own || !can_be(own, wanted.get(name)!)) return null;
      result.set(name, own_name);
      const named = mentions(own);
      for (const [index, mention] of mentions(wanted.get(name)!).entries()) {
        const partner = named[index]!;
        const owner = owner_of_skill.get(mention);
        if (wanted.has(mention)) pairs.push([mention, partner]);
        else if (owner !== undefined) {
          const type = [...home.types.values()].find(
            (candidate) => candidate.profile.specialist_skill === partner,
          );
          if (!type) return null;
          pairs.push([owner, type.worker_type]);
        } else if (partner !== mention) return null;
      }
    }
    return result;
  };
  let chosen = new Map<string, string>();
  for (const name of wanted.keys())
    for (const own_name of home.types.keys()) {
      if (chosen.has(name)) break;
      chosen = with_partners(chosen, [name, own_name]) ?? chosen;
    }
  return chosen;
}
/** A type that is already here from an earlier Add is used again, so Add makes no second copy. */
export function fit_names(
  source: Package,
  home: HomeNames,
): { fitted: Package; reused: ReadonlySet<string> } {
  const reused = types_to_reuse(source, home);
  return {
    fitted: with_names(source, names_for(source, home, reused)),
    reused: new Set(reused.values()),
  };
}
