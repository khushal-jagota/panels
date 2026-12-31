import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { mkdir, copyFile, stat } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { is_picture, picture_size, inline_picture } from './page_pictures.ts';
import { file_type } from './mime.ts';

export const film_key = (page: string) =>
  'page-film:' + createHash('sha256').update(page).digest('hex') + ':';
export const film_name = (address: string) => randomUUID() + extname(address).toLowerCase();
/** An app of an earlier version finds only this marker, so the home still writes it. */
export const film_marker = (name: string) => 'panels-film:' + name;
/** A page of a later version has the other marker. The film is the same. */
export const FILM_MARKERS = /(?:panels|regular-staff)-film:([a-f0-9-]{36}\.[a-z0-9]+)/g;
const valid = (name: string) =>
  /^[0-9a-f-]{36}\.[a-z0-9]+$/.test(name) &&
  (file_type(name).mime.startsWith('video/') || is_picture(name));

export const film_folder = (db: string, holder: string, id: string) =>
  join(dirname(db), 'files', 'proposal-files', holder, id, 'films');
export type Films = Map<string, string>;

/** Only an upload that came with this particular page can supply one of its films. */
export function keep_films(folder: string, page: string, uploads: ReadonlyMap<string, string>) {
  const prefix = film_key(page);
  for (const [key, path] of uploads) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    if (!valid(name)) continue;
    mkdirSync(folder, { recursive: true });
    const target = join(folder, name);
    if (!existsSync(target)) copyFileSync(path, target, constants.COPYFILE_FICLONE);
  }
}

export function kept_films(folder: string): Films {
  const films: Films = new Map();
  if (existsSync(folder))
    for (const name of readdirSync(folder)) {
      if (valid(name)) films.set(film_marker(name), join(folder, name));
    }
  return films;
}

export function copy_films(from: string, to: string) {
  for (const path of kept_films(from).values()) {
    mkdirSync(to, { recursive: true });
    copyFileSync(path, join(to, path.slice(from.length + 1)), constants.COPYFILE_FICLONE);
  }
}

export async function copy_film(folder: string, source: string, needed: string, room: number) {
  const info = await stat(source);
  if (!info.isFile()) return null;
  if (inline_picture(needed, info.size)) return;
  if (info.size > room) return 'too_large' as const;
  await mkdir(folder, { recursive: true });
  const name = film_name(needed);
  await copyFile(source, join(folder, name));
  return {
    marker: film_marker(name),
    size: info.size,
    picture: await picture_size(join(folder, name)),
  };
}
