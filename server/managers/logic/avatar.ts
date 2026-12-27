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
  'owl',
  'sage',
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
 * Paint order is shared with the web and iPhone apps; keep it in sync, including the retired colours.
 */
export const AVATAR_COLOURS = [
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
  'colour-gold',
  'colour-steel',
  'colour-14',
  'colour-15',
  'colour-16',
] as const;
export type AvatarColour = (typeof AVATAR_COLOURS)[number];

/** Retired keys that stored rows and older clients still send, and the colour each one is now. */
const RETIRED_COLOURS: Partial<Record<AvatarColour, AvatarColour>> = {
  'colour-7': 'colour-13',
  'colour-9': 'colour-13',
  'colour-10': 'colour-1',
  'colour-11': 'colour-5',
};
export function current_colour(colour: AvatarColour): AvatarColour {
  return RETIRED_COLOURS[colour] ?? colour;
}

/** The fourteen, in picker order. The Boss and every Manager choose from the same ones. */
export const MANAGER_COLOURS: readonly AvatarColour[] = [
  'colour-1',
  'colour-14',
  'colour-2',
  'colour-3',
  'colour-gold',
  'colour-15',
  'colour-8',
  'colour-4',
  'colour-5',
  'colour-steel',
  'colour-6',
  'colour-16',
  'colour-13',
  'colour-12',
];
/** Picker order only. Stored keys and catalog order do not move. Six to a row. */
export const CHARACTERS_SHOWN: readonly AvatarCharacter[] = [
  'toadstool',
  'daisy',
  'ghost',
  'headphones',
  'kettle',
  'racer',
  'orbit',
  'terminal',
  'diver',
  'director',
  'press',
  'officer',
  'wizard',
  'painter',
  'jester',
  'centurion',
  'wings',
  'flare',
  'owl',
  'sage',
];
export const EYES_SHOWN: readonly AvatarEyes[] = [
  'deadpan',
  'worried',
  'skeptic',
  'joy',
  'hearts',
  'pips',
  'lizard',
  'stern',
  'round',
  'spark',
  'spiral',
  'crosses',
];

export function next_manager_colour(used: readonly AvatarColour[]): AvatarColour {
  return least_used(MANAGER_COLOURS, used.map(current_colour));
}
