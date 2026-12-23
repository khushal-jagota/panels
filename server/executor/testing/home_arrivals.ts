/** A list of a home that arrives over what the machine already has. */
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import type { HomeEntry } from '../wire.generated.ts';
import { bring_home } from '../machine/transport/home_arrival.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** Null is a folder, `->x` a link to x, and any other text a file. */
type Home = Record<string, string | null>;
function entries_of(home: Home): HomeEntry[] {
  return Object.entries(home).map(([relative_path, text]) => {
    const facts = { relative_path, modified_us: 1_700_000_000_000_000 };
    if (text === null) return { ...facts, kind: 'folder', mode: 0o755 };
    if (text.startsWith('->'))
      return { ...facts, kind: 'link', mode: 0o777, target: text.slice(2) };
    return { ...facts, kind: 'file', mode: 0o644, sha256: sha(text), byte_count: text.length };
  });
}
function tree(folder: string, at = ''): Home {
  const found: Home = {};
  for (const name of readdirSync(join(folder, at)).sort()) {
    const path = at ? `${at}/${name}` : name;
    if (path === 'earlier-files' || path === '.arrival-notice') continue;
    const info = lstatSync(join(folder, path));
    if (info.isDirectory()) Object.assign(found, { [path]: null }, tree(folder, path));
    else
      found[path] = info.isSymbolicLink()
        ? `->${readlinkSync(join(folder, path))}`
        : readFileSync(join(folder, path), 'utf8');
  }
  return found;
}
/** Each path that a list must not have, with one entry that is there twice. */
export const unsafe_homes: [HomeEntry[], RegExp][] = [
  [entries_of({ '../out': null }), /not a path in the home/],
  [entries_of({ '../out': '->x' }), /not a path in the home/],
  [entries_of({ '/out': null }), /not a path in the home/],
  [entries_of({ 'a//b': null }), /not a path in the home/],
  [entries_of({ 'a/./b': 'x' }), /not a path in the home/],
  [entries_of({ 'a\0b': null }), /not a path in the home/],
  [[...entries_of({ a: null }), ...entries_of({ a: '->..' })], /is there twice/],
  [entries_of({ a: '->..', 'a/b': null }), /does not name as a folder/],
  [entries_of({ a: 'x', 'a/b': 'x' }), /does not name as a folder/],
  [entries_of({ a: '->..', 'A/b': '->x' }), /does not name as a folder/],
  [entries_of({ 'earlier-files': null }), /a move uses itself/],
  [entries_of({ 'Earlier-Files': 'x' }), /a move uses itself/],
  [entries_of({ '.arrival-notice': 'x' }), /a move uses itself/],
  [[{ relative_path: 'a', kind: 'file', mode: 0o644, modified_us: 1 }], /has no version/],
];
export async function check_home_arrivals(root: string, as_mac: (folder: string | null) => void) {
  let count = 0;
  const machine = (old: Home) => {
    const folder = join(root, `homes-${++count}`, 'home');
    mkdirSync(folder, { recursive: true });
    for (const [path, text] of Object.entries(old)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text!);
    }
    const bring = async (entries: HomeEntry[], texts: string[], missing?: string) => {
      const list = entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
      const store = new Map([list, ...texts].map((text) => [sha(text), text]));
      await bring_home({
        owner_id: 'm_roses',
        folder,
        list: { sha256: sha(list), byte_count: list.length },
        move_note: null,
        signal: new AbortController().signal,
        files: {
          file_digest: async (path) => {
            const text = readFileSync(path, 'utf8');
            return [sha(text), text.length];
          },
        },
        transfer: {
          download_ticket_file: async ({ relative_path, sha256 }, target) => {
            if (relative_path === missing) throw new Error('the line broke');
            writeFileSync(target, store.get(sha256)!);
          },
        },
      });
    };
    return {
      folder,
      bring_entries: (entries: HomeEntry[]) => bring(entries, ['x']),
      bring: (home: Home, missing?: string) =>
        bring(
          entries_of(home),
          Object.values(home).filter((text) => text !== null),
          missing,
        ),
      earlier: () => {
        const dates = readdirSync(join(folder, 'earlier-files'));
        expect(dates).toHaveLength(1);
        return tree(join(folder, 'earlier-files', dates[0]!));
      },
    };
  };
  // A bad list changes nothing, in the home or beside it.
  for (const [entries, problem] of unsafe_homes) {
    const m = machine({ 'own.md': 'own' });
    await expect(m.bring_entries(entries)).rejects.toThrow(problem);
    expect(readdirSync(dirname(m.folder))).toEqual(['home']);
    expect(tree(m.folder)).toMatchObject({ 'own.md': 'own' });
  }
  // On a Mac, a new top name can differ from the old one only in capital letters.
  const mac = machine({ 'Notes.md': 'old notes', 'Rules/a.md': 'old rule' });
  as_mac(mac.folder);
  const renamed = { 'notes.md': 'new notes', rules: null, 'rules/a.md': 'new rule' };
  await mac.bring(renamed);
  as_mac(null);
  expect(tree(mac.folder)).toEqual(renamed);
  expect(mac.earlier()).toEqual({ 'Notes.md': 'old notes', Rules: null, 'Rules/a.md': 'old rule' });
  // A name that a move uses itself stays where it is, also with other capital letters.
  const named = machine({ 'Earlier-Files/f': 'own', 'm.md': 'old' });
  as_mac(named.folder);
  await named.bring({ 'm.md': 'new' });
  as_mac(null);
  expect(readFileSync(join(named.folder, 'm.md'), 'utf8')).toBe('new');
  expect(readFileSync(join(named.folder, 'Earlier-Files/f'), 'utf8')).toBe('own');
  // The home changed after a failed try: a folder became a file or a link, and one is gone.
  const first = { x: null, 'x/f': 'one', gone: null, 'gone/g': 'two', z: 'three' };
  for (const later of [{ x: 'a file', z: 'three' }, { x: '->z', z: 'three' }, { z: 'three' }]) {
    const m = machine({});
    await expect(m.bring(first, 'z')).rejects.toThrow('"z": the line broke');
    await m.bring(later as Home);
    expect(tree(m.folder)).toEqual(later);
  }
  // Nobody can write in a top folder that was here before.
  const closed = machine({ 'a.md': 'old', 'shut/f': 'old', 'z.md': 'old' });
  chmodSync(join(closed.folder, 'shut'), 0o555);
  const open = { 'a.md': 'new', shut: null, 'shut/f': 'new', 'z.md': 'new' };
  await closed.bring(open);
  expect(tree(closed.folder)).toEqual(open);
  expect(closed.earlier()).toEqual({ 'a.md': 'old', shut: null, 'shut/f': 'old', 'z.md': 'old' });
}
