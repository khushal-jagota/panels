import { HOME_KEY_NAMES } from '../configuration.ts';

export type HomeKeyName = (typeof HOME_KEY_NAMES)[number];
export const is_home_key = (name: string): name is HomeKeyName =>
  (HOME_KEY_NAMES as readonly string[]).includes(name);
