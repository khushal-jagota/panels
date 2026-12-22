/**
 * Keys are stored and named by the web and iPhone apps, so never rename or reorder them; catalog
 * order breaks default ties.
 */
export const AVATAR_CHARACTERS = [
  'wizard',
  'toadstool',
  'racer',
  'diver',
  'ghost',
  'officer',
  'painter',
  'headphones',
  'press',
  'jester',
  'director',
  'terminal',
  'daisy',
  'orbit',
  'flare',
  'kettle',
  'centurion',
  'wings',
] as const;
export const AVATAR_EYES = [
  'deadpan',
  'round',
  'stern',
  'worried',
  'pips',
  'skeptic',
  'lizard',
  'joy',
  'spark',
  'spiral',
  'crosses',
  'hearts',
] as const;
export type AvatarCharacter = (typeof AVATAR_CHARACTERS)[number];
export type AvatarEyes = (typeof AVATAR_EYES)[number];
export interface Avatar {
  character: AvatarCharacter;
  eyes: AvatarEyes;
}
export const CHIEF_DEFAULT_AVATAR: Avatar = { character: 'centurion', eyes: 'deadpan' };

export function isAvatarCharacter(value: unknown): value is AvatarCharacter {
  return (AVATAR_CHARACTERS as readonly unknown[]).includes(value);
}
export function isAvatarEyes(value: unknown): value is AvatarEyes {
  return (AVATAR_EYES as readonly unknown[]).includes(value);
}

export function next_default_avatar(existing_defaults: readonly Avatar[]): Avatar {
  const used = [CHIEF_DEFAULT_AVATAR, ...existing_defaults];
  return {
    character: least_used(
      AVATAR_CHARACTERS,
      used.map((avatar) => avatar.character),
    ),
    eyes: least_used(
      AVATAR_EYES,
      used.map((avatar) => avatar.eyes),
    ),
  };
}
function least_used<Key extends string>(catalog: readonly Key[], uses: readonly string[]): Key {
  const counts = new Map<string, number>(catalog.map((key) => [key, 0]));
  for (const key of uses) if (counts.has(key)) counts.set(key, counts.get(key)! + 1);
  return catalog.reduce((best, key) => (counts.get(key)! < counts.get(best)! ? key : best));
}

/**
 * Paint order is shared with the web and iPhone apps; keep it in sync, including retired Violet.
 */
export const NUMBERED_COLOURS = [
  'colour-1',
  'colour-2',
  'colour-3',
  'colour-4',
  'colour-5',
  'colour-6',
  'colour-7',
  'colour-8',
  'colour-9',
  'colour-10',
  'colour-11',
  'colour-12',
  'colour-13',
] as const;
export type ManagerColour = (typeof NUMBERED_COLOURS)[number];
export const AVATAR_COLOURS = [...NUMBERED_COLOURS, 'colour-gold', 'colour-steel'] as const;
export type AvatarColour = (typeof AVATAR_COLOURS)[number];

/**
 * Stored rows and older clients still send colour-7 (retired Violet), which must keep mapping to
 * colour-13.
 */
export function current_colour(colour: AvatarColour): AvatarColour {
  return colour === 'colour-7' ? 'colour-13' : colour;
}

export const MANAGER_COLOURS = NUMBERED_COLOURS.filter(
  (colour) => current_colour(colour) === colour,
);

export function next_manager_colour(used: readonly AvatarColour[]): ManagerColour {
  return least_used(MANAGER_COLOURS, used.map(current_colour));
}
