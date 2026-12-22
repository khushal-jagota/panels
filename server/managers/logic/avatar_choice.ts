/** The list service bundles this file, so it must not reach the database or the machine. */
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import {
  AVATAR_COLOURS,
  current_colour,
  isAvatarCharacter,
  isAvatarEyes,
  NUMBERED_COLOURS,
  type Avatar,
  type AvatarColour,
  type ManagerColour,
} from './avatar.ts';

export function parse_colour(raw: unknown, chief: true): AvatarColour | null;
export function parse_colour(raw: unknown, chief?: false): ManagerColour | null;
export function parse_colour(raw: unknown, chief = false): AvatarColour | null {
  if (raw === null) return null;
  const colour = (chief ? AVATAR_COLOURS : NUMBERED_COLOURS).find((key) => key === raw);
  if (!colour) throw new PlannerError('validation', 'Choose a colour from the avatar palette');
  return current_colour(colour);
}

/** A request's `avatar`: a choice of two catalog keys, or null to clear the choice. */
export function parse_avatar_choice(raw: unknown): Avatar | null {
  if (raw === null) return null;
  if (
    !is_record(raw) ||
    Object.keys(raw).sort().join(',') !== 'character,eyes' ||
    !isAvatarCharacter(raw.character) ||
    !isAvatarEyes(raw.eyes)
  )
    throw new PlannerError(
      'validation',
      'avatar must be null or { character, eyes } with keys from the avatar catalog',
    );
  return { character: raw.character, eyes: raw.eyes };
}
