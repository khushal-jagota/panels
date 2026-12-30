import { buffer } from 'node:stream/consumers';
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';
import { PlannerError } from '../core/contracts.ts';
import { MAX_ENVELOPE_BYTES } from '../executor/configuration.ts';
import { private_entry } from './private_entry.ts';
import type { SkillFile } from './personal_contracts.ts';

export interface ImportFile {
  path: string;
  size: number;
  executable: boolean;
  link?: boolean;
  read(): Promise<Buffer>;
}

export async function archive_files(bytes: Buffer): Promise<ImportFile[]> {
  const zip = await yauzl.fromBufferPromise(bytes, { strictFileNames: true });
  const files: ImportFile[] = [];
  for await (const entry of zip.eachEntry()) {
    const mode = entry.externalFileAttributes >>> 16;
    const type = mode & 0o170000;
    if (entry.fileName.endsWith('/') && type !== 0o120000) continue;
    files.push({
      path: entry.fileName,
      size: entry.uncompressedSize,
      executable: !!(mode & 0o111),
      link: type !== 0 && type !== 0o100000,
      async read() {
        const bytes = await buffer(await zip.openReadStreamPromise(entry));
        if (crc32(bytes) !== entry.crc32) throw new Error('Bad archive checksum');
        return bytes;
      },
    });
  }
  return files;
}

function omission(file: ImportFile) {
  if (file.link) return 'links';
  const parts = file.path.split('/');
  if (parts.some((name) => name.startsWith('.'))) return 'hidden files';
  if (parts.some(private_entry)) return 'private settings or synced files';
}

export function skill_folders(files: ImportFile[]) {
  const outside = new Set<string>();
  const folders = new Map<string, ImportFile[]>();
  for (const file of files) {
    if (omission(file)) continue;
    const { path } = file;
    if (path === 'SKILL.md' || path.endsWith('/SKILL.md')) {
      const prefix = path.slice(0, -'SKILL.md'.length);
      if (folders.has(prefix))
        throw new PlannerError('validation', 'This folder has two SKILL.md files.');
      folders.set(prefix, []);
    }
  }
  if (!folders.size)
    throw new PlannerError(
      'validation',
      'No SKILL.md file was found. Choose a skill file or folder.',
    );
  // A nested skill has its own preview and choice.
  for (const file of files) {
    let path = file.path;
    for (;;) {
      const index = path.lastIndexOf('/');
      const prefix = path.slice(0, index + 1);
      const folder = folders.get(prefix);
      if (folder) {
        folder.push({ ...file, path: file.path.slice(prefix.length) });
        break;
      }
      if (index < 0) {
        outside.add(omission(file) ?? 'files outside skill folders');
        break;
      }
      path = path.slice(0, index);
    }
  }
  return { folders, outside };
}

export async function read_skill_folder(folder: ImportFile[], outside: Set<string>) {
  const attachments: SkillFile[] = [];
  const skipped = new Set(outside);
  let text = '';
  let remaining = MAX_ENVELOPE_BYTES / 2;
  for (const file of folder) {
    const reason = omission(file);
    if (reason) {
      skipped.add(reason);
      continue;
    }
    if (file.size > remaining)
      throw new PlannerError('validation', 'This skill is too large to copy.');
    const bytes = await file.read();
    if (bytes.length !== file.size) throw new Error('Incomplete file');
    remaining -= bytes.length;
    if (file.path === 'SKILL.md')
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    else
      attachments.push({
        path: file.path,
        content: bytes.toString('base64'),
        executable: file.executable,
      });
  }
  if (!text.trim()) throw new PlannerError('validation', 'This file is empty.');
  return { text, attachments, skipped: [...skipped] };
}
