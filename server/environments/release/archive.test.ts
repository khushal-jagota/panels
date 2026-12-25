import { closeSync, lstatSync, openSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Header, Pax } from 'tar';
import type { HeaderData } from 'tar';
import { confirm_disk, written } from '../../core/disk_confirm.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { extract_app_archive, extract_git_export, hash_archive } from './archive.ts';
import { ARCHIVE_MAX_COMPRESSED_BYTES, ARCHIVE_MAX_MEMBER_BYTES } from './configuration.ts';
import { LINUX_EXECUTOR } from './contracts.ts';
import { ArchiveMembers } from './logic/archive_members.ts';

const revision = 'a'.repeat(40);
const owner = new ChildProcesses();
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'panels-unpack-'));
});
afterAll(async () => {
  await owner.settled();
  await rm(root, { recursive: true, force: true });
});

type Member = HeaderData & { path: string; body?: string };
function tar(members: readonly Member[]): Buffer {
  return Buffer.concat([
    ...members.map(({ body = '', ...member }) => {
      const block = Buffer.alloc(512 + Math.ceil(body.length / 512) * 512);
      new Header({ type: 'File', mode: 0o644, size: body.length, ...member }).encode(block);
      block.write(body, 512);
      const long = member.path.length > 100 ? new Pax({ path: member.path }).encode() : '';
      return Buffer.concat([Buffer.from(long), block]);
    }),
    Buffer.alloc(1024),
  ]);
}
const execution = () => ({
  child_processes: owner,
  signal: new AbortController().signal,
  deadline: null,
});
async function unpack(name: string, archive: string): Promise<void> {
  await extract_app_archive(
    archive,
    join(root, name, 'app'),
    await hash_archive(archive),
    revision,
    owner,
    undefined,
    execution(),
    LINUX_EXECUTOR,
  );
}
const link = (path: string, linkpath: string, type: 'Link' | 'SymbolicLink' = 'SymbolicLink') => ({
  path,
  linkpath,
  type,
});

// Risk: a faster write of the files loses a refusal, or leaves files after one.
const REFUSED: readonly [string, Member[], string][] = [
  ['parent path', [{ path: 'a/../../outside', body: 'x' }], 'unsafe or duplicate paths'],
  ['absolute path', [{ path: '/outside', body: 'x' }], 'unsafe or duplicate paths'],
  [
    'file two times',
    [
      { path: 'file', body: 'one' },
      { path: './file', body: 'two' },
    ],
    'unsafe or duplicate paths',
  ],
  ['link out', [link('a/link', '../../outside')], 'an outside link'],
  ['absolute link', [link('link', '/outside')], 'an outside link'],
  ['hard link out', [link('link', '../outside', 'Link')], 'an outside link'],
  [
    'file behind a link',
    [{ path: 'b', type: 'Directory' }, link('a', 'b'), { path: 'a/file', body: 'x' }],
    'a member behind a link or file',
  ],
  [
    'member over the size limit',
    [{ path: 'file', size: ARCHIVE_MAX_MEMBER_BYTES + 1 }],
    'exceeds member size limit',
  ],
];
test('the unpacker refuses each bad archive and leaves nothing', async () => {
  for (const [name, members, reason] of REFUSED) {
    const bytes = tar(members);
    const check = () => {
      const checked = new ArchiveMembers();
      checked.feed(bytes);
      checked.finish();
    };
    expect.soft(check, name).toThrow(reason);
    const archive = join(root, name + '.tar.gz');
    await writeFile(archive, gzipSync(bytes));
    await expect.soft(unpack(name, archive), name).rejects.toThrow();
    expect.soft(await readdir(root), name).not.toContain('outside');
    expect.soft(await readdir(join(root, name)).catch(() => []), name).toEqual([]);
  }
});

// Risk: a file that did not reach the disk whole counts as unpacked, or a flush that fails counts as
// one that succeeded.
test('a fault on the disk is an error, and a failed write leaves nothing', async () => {
  const file = openSync(root, 'r');
  closeSync(file);
  expect.soft(() => confirm_disk(file), 'confirm').toThrow('EBADF');
  if (process.platform === 'darwin') expect.soft(() => written(file), 'written').toThrow('EBADF');

  // The checks accept this name and the file system does not, so the write itself fails.
  const archive = join(root, 'long.tar.gz');
  await writeFile(archive, gzipSync(tar([{ path: 'n'.repeat(300), body: 'x' }])));
  await expect.soft(unpack('long', archive), 'write').rejects.toThrow('ENAMETOOLONG');
  expect.soft(await readdir(join(root, 'long')), 'write').toEqual([]);
});

test('the unpacker refuses an archive over the compressed size limit', async () => {
  const archive = join(root, 'large.tar.gz');
  const file = await open(archive, 'wx');
  await file.truncate(ARCHIVE_MAX_COMPRESSED_BYTES + 1);
  await file.close();
  await expect(
    extract_app_archive(archive, join(root, 'large'), '', revision, owner),
  ).rejects.toThrow('exceeds compressed size limit');
});

test('an unpacked release keeps its files, modes, times and links', async () => {
  const archive = join(root, 'source.tar');
  const mtime = new Date('2026-01-02T03:04:05Z');
  await writeFile(
    archive,
    tar([
      { path: 'folder/tool', body: 'x'.repeat(5000), mode: 0o755, mtime },
      { ...link('folder/same', 'folder/tool', 'Link'), mode: 0o755, mtime },
      link('links/deep/tool', '../../folder/tool'),
    ]),
  );
  const output = join(root, 'source');
  await extract_git_export(archive, output, execution());
  const tool = lstatSync(join(output, 'folder/tool'));
  expect([tool.mode & 0o777, tool.mtime, tool.size]).toEqual([0o755, mtime, 5000]);
  expect(lstatSync(join(output, 'folder/same')).ino).toBe(tool.ino);
  expect(readlinkSync(join(output, 'links/deep/tool'))).toBe('../../folder/tool');
  expect(readFileSync(join(output, 'links/deep/tool'), 'utf8')).toBe('x'.repeat(5000));
});
