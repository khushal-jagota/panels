import { createHash } from 'node:crypto';
import { mkdir, open, readdir, rename, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_ENVELOPE_BYTES } from '../configuration.ts';
import { decode_value } from '../../protocol_values.ts';
import { validate_skill_source } from '../../skills.ts';
import type { CanonicalSkillSource } from '../../wire.generated.ts';

export interface PersonalCopy {
  digest: string;
  name: string;
  source?: CanonicalSkillSource;
}
export type FetchPart = (key: string, offset: number) => Promise<Buffer>;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const valid = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export class SkillTransfer {
  private folder: string;
  private running?: Promise<void>;
  private unfinished = false;
  private present = new Map<string, string>();
  installed = '';
  shared: string[] = [];
  private fetch_part: FetchPart;
  private publish: (copies: PersonalCopy[]) => Promise<void>;
  constructor(
    root: string,
    fetch_part: FetchPart,
    publish: (copies: PersonalCopy[]) => Promise<void>,
  ) {
    this.fetch_part = fetch_part;
    this.publish = publish;
    this.folder = join(root, 'skill-downloads');
  }
  async ensure(version: string) {
    while (this.running) await this.running;
    if (this.installed === version && !this.unfinished) return;
    this.unfinished = true;
    try {
      this.running = this.update(version);
      await this.running;
      this.unfinished = false;
    } finally {
      this.running = undefined;
    }
  }
  private async download(key: string) {
    if (!valid(key)) throw new Error('Invalid skill digest.');
    const path = join(this.folder, key);
    const cached = await readFile(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (cached && hash(cached) === key) return cached;
    const part = path + '.part';
    const file = await open(part, 'a+', 0o600);
    try {
      let offset = (await file.stat()).size;
      for (;;) {
        const bytes = await this.fetch_part(key, offset);
        await file.writeFile(bytes);
        offset += bytes.length;
        if (bytes.length < MAX_ENVELOPE_BYTES) break;
      }
      await file.sync();
    } finally {
      await file.close();
    }
    const bytes = await readFile(part);
    if (hash(bytes) !== key) {
      await rm(part);
      throw new Error('Skill download did not match.');
    }
    await rename(part, path);
    return bytes;
  }
  private async update(version: string) {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const manifest = JSON.parse((await this.download(version)).toString('utf8'));
    const copies: PersonalCopy[] = [];
    const names = new Set<string>();
    const present = new Map<string, string>();
    const keep = new Set([version]);
    const shared: string[] = [];
    for (const { digest, shared_folder } of manifest) {
      let name = this.present.get(digest);
      let source: CanonicalSkillSource | undefined;
      if (name === undefined) {
        source = decode_value(
          JSON.parse((await this.download(digest)).toString('utf8')),
          'CanonicalSkillSource',
        );
        if (!source.personal) throw new Error('Invalid personal skill.');
        validate_skill_source(source);
        name = source.skill_name;
      }
      if (names.has(name.toLowerCase())) throw new Error('Duplicate personal skill.');
      names.add(name.toLowerCase());
      if (shared_folder) shared.push(shared_folder);
      copies.push({ source, digest, name });
      present.set(digest, name);
      keep.add(digest);
    }
    await this.publish(copies);
    for (const name of await readdir(this.folder)) {
      if (!keep.has(name) && /^[a-f0-9]{64}(\.part)?$/.test(name))
        await rm(join(this.folder, name), { force: true });
    }
    this.present = present;
    this.installed = version;
    this.shared = shared;
  }
}
