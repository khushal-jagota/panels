/** The avatars of The Boss and the Managers: each stored default, the owner's choice, and the colour. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { update_supervisor } from './data.ts';
import { CHIEF_ID, ORDINARY_MANAGERS } from './supervisors.ts';
import {
  isAvatarCharacter,
  isAvatarEyes,
  next_default_avatar,
  type Avatar,
  type AvatarColour,
  type ManagerColour,
  NUMBERED_COLOURS,
  AVATAR_COLOURS,
  current_colour,
  next_manager_colour,
} from './logic/avatar.ts';
import type { AvatarEntry, AvatarsResponse } from './contracts.ts';

function stored_avatar(character: string | null, eyes: string | null): Avatar | null {
  if (character === null && eyes === null) return null;
  if (!isAvatarCharacter(character) || !isAvatarEyes(eyes))
    throw new Error(`A stored avatar is not in the catalog: ${character} ${eyes}`);
  return { character, eyes };
}

/** The default a Manager created now stores, spread across the defaults already stored. */
export function new_manager_default_avatar(sql: ReadSql): Avatar & { colour: ManagerColour } {
  const rows = sql.all<{
    character: string | null;
    eyes: string | null;
    colour: ManagerColour;
    settled: number;
  }>(
    'SELECT avatar_default_character AS character, avatar_default_eyes AS eyes, COALESCE(colour, colour_default) AS colour, settled FROM ' +
      ORDINARY_MANAGERS,
  );
  const used: AvatarColour[] = rows.filter((row) => !row.settled).map((row) => row.colour);
  used.push(read_chief_avatar(sql).colour);
  return {
    ...next_default_avatar(rows.flatMap((row) => stored_avatar(row.character, row.eyes) ?? [])),
    colour: next_manager_colour(used),
  };
}

interface AvatarRow {
  id: string;
  settled: number;
  avatar_default_character: string | null;
  avatar_default_eyes: string | null;
  avatar_character: string | null;
  avatar_eyes: string | null;
  colour_default: AvatarColour;
  colour: AvatarColour | null;
}
function entry(row: AvatarRow): AvatarEntry {
  const avatar_default = stored_avatar(row.avatar_default_character, row.avatar_default_eyes);
  if (!avatar_default) throw new Error(`Manager ${row.id} has no stored avatar default`);
  return {
    avatar: stored_avatar(row.avatar_character, row.avatar_eyes) ?? avatar_default,
    avatar_default,
    colour: current_colour(row.colour ?? row.colour_default),
    colour_default: current_colour(row.colour_default),
  };
}
function read_avatar(sql: ReadSql, id: string): AvatarEntry {
  const row = sql.get<AvatarRow>('SELECT * FROM managers WHERE id=?', [id]);
  if (!row) throw new PlannerError('not_found', 'manager not found', { id });
  return entry(row);
}
export function read_chief_avatar(sql: ReadSql): AvatarEntry {
  return read_avatar(sql, CHIEF_ID);
}

export function set_chief_avatar(
  tx: TransactionSql,
  avatar: Avatar | null,
  colour: AvatarColour | null | undefined,
  now: number,
): AvatarEntry {
  update_supervisor(tx, CHIEF_ID, { edits: {}, avatar, colour, now });
  return read_chief_avatar(tx);
}

export function read_manager_avatar(
  sql: ReadSql,
  id: string,
): { avatar: Avatar; colour: ManagerColour } {
  const { avatar, colour } = read_avatar(sql, id);
  return { avatar, colour: colour as ManagerColour };
}

export function read_avatars(sql: ReadSql): AvatarsResponse {
  const rows = sql.all<AvatarRow>(
    `SELECT * FROM ${ORDINARY_MANAGERS} ORDER BY sidebar_position, id`,
  );
  return {
    chief: read_chief_avatar(sql),
    managers: rows.map((row) => ({ id: row.id, settled: Boolean(row.settled), ...entry(row) })),
  };
}
