import { encoded_length, fits_storage, skill_storage_message } from './size.ts';
import { buffer } from 'node:stream/consumers';
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';
import { without_known_keys } from '../conversation/backends/known_keys.ts';
import { PlannerError } from '../core/contracts.ts';
import { private_path } from './private_entry.ts';
import type { SkillFile } from './personal_contracts.ts';

export interface ImportFile {
  path: string;
  size: number;
  executable: boolean;
  link?: boolean;
  read(): Promise<Buffer>;
}

export async function archive_files(bytes: Buffer): Promise<ImportFile[]> {
  return zip_files(await yauzl.fromBufferPromise(bytes, { strictFileNames: true }));
}

export async function zip_files(zip: yauzl.ZipFile): Promise<ImportFile[]> {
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

export function skill_folders(files: ImportFile[]) {
  const folders = new Map<string, { manifest: ImportFile; files: ImportFile[] }>();
  for (const file of files) {
    const { path } = file;
    if (path !== 'SKILL.md' && !path.endsWith('/SKILL.md')) continue;
    if (file.link || private_path(path)) continue;
    const prefix = path.slice(0, -'SKILL.md'.length);
    if (folders.has(prefix))
      throw new PlannerError('validation', 'This folder has two SKILL.md files.');
    folders.set(prefix, { manifest: file, files: [] });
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
        if (file !== folder.manifest)
          folder.files.push({ ...file, path: file.path.slice(prefix.length) });
        break;
      }
      if (index < 0) break;
      path = path.slice(0, index);
    }
  }
  return folders;
}

async function read_file(file: ImportFile) {
  const bytes = await file.read();
  if (bytes.length !== file.size) throw new Error('Incomplete file');
  return bytes;
}

export async function read_manifest(file: ImportFile) {
  const bytes = await read_file(file);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (!text.trim()) throw new PlannerError('validation', 'This file is empty.');
  return text;
}

export async function read_skill_folder(files: ImportFile[], text: string) {
  const attachments: SkillFile[] = [];
  const skipped: string[] = [];
  let length = JSON.stringify(text).length;
  for (const file of files) {
    if (file.link || private_path(file.path)) {
      const reason = file.link
        ? 'link'
        : file.path.split('/').some((part) => part.startsWith('.'))
          ? 'hidden'
          : 'synced folder';
      skipped.push(without_known_keys(file.path) + ' (' + reason + ')');
      continue;
    }
    length += encoded_length(file.size);
    if (!fits_storage(length)) throw new PlannerError('validation', skill_storage_message);
    const bytes = await read_file(file);
    attachments.push({
      path: file.path,
      content: bytes.toString('base64'),
      executable: file.executable,
    });
  }
  return { text, attachments, skipped };
}
