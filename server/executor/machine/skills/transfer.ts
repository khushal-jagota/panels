import { setTimeout as pause } from 'node:timers/promises';
import { ExecutorHttpError } from '../transport/errors.ts';
import { skill_issue } from './issue.ts';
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

class TransferInterrupted extends Error {}
class SkillDownloadFailed extends Error {}
export class SkillTransfer {
  private folder: string;
  private running?: Promise<void>;
  private unfinished = false;
  private present = new Map<string, string>();
  installed = '';
  issues: string[] = [];
  private async part(key: string, offset: number) {
    try {
      return await this.fetch_part(key, offset);
    } catch (error) {
      throw new TransferInterrupted(error instanceof Error ? error.message : 'Connection lost', {
        cause: error,
      });
    }
  }

  // A queued start can outlive any number of changes at home, even when its
  // original version still matches the one on disk.
  async for_start(signal: AbortSignal, waiting: () => void) {
    let reported = false;
    const wait = () => {
      if (!reported) {
        reported = true;
        waiting();
      }
    };
    const slow = setTimeout(wait, 500);
    try {
      for (;;) {
        signal.throwIfAborted();
        try {
          if (this.running) {
            wait();
            await this.running;
          }
          const current = (await this.part('current', 0)).toString();
          signal.throwIfAborted();
          if (this.installed !== current || this.unfinished) wait();
          await this.ensure(current);
          return current;
        } catch (error) {
          if (!(error instanceof TransferInterrupted)) throw error;
          wait();
          await pause(500, undefined, { signal });
        }
      }
    } finally {
      clearTimeout(slow);
    }
  }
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
        const bytes = await this.part(key, offset);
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
      throw new SkillDownloadFailed('The files did not match the saved copy.');
    }
    await rename(part, path);
    return bytes;
  }
  private async download_current(digest: string, version: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.download(digest);
      } catch (error) {
        let failure: SkillDownloadFailed;
        if (error instanceof SkillDownloadFailed) failure = error;
        else if (error instanceof TransferInterrupted && error.cause instanceof ExecutorHttpError)
          failure = new SkillDownloadFailed(
            `The home could not send the files (HTTP ${error.cause.status}).`,
          );
        else throw error;
        // A changed set or an unreachable home must restart the transfer, never omit a skill.
        if ((await this.part('current', 0)).toString() !== version)
          throw new TransferInterrupted('Skill list changed.');
        if (attempt === 3) throw failure;
        await pause(250);
      }
    }
  }
  private async update(version: string) {
    const parts: Buffer[] = [];
    for (let offset = 0; ; offset += MAX_ENVELOPE_BYTES) {
      const part = await this.part(version, offset);
      parts.push(part);
      if (part.length < MAX_ENVELOPE_BYTES) break;
    }
    const index = Buffer.concat(parts);
    if (hash(index) !== version) throw new TransferInterrupted('Skill list changed.');
    const manifest: { name: string; digest: string; shared_folder?: string }[] = JSON.parse(
      index.toString(),
    );
    const copies: PersonalCopy[] = [];
    const present = new Map<string, string>();
    const shared: string[] = [];
    const issues: string[] = [];
    for (const { digest, name, shared_folder } of manifest) {
      try {
        let source: CanonicalSkillSource | undefined;
        if (!this.present.has(digest)) {
          await mkdir(this.folder, { recursive: true, mode: 0o700 });
          source = decode_value(
            JSON.parse((await this.download_current(digest, version)).toString()),
            'CanonicalSkillSource',
          );
          if (!source.personal || source.skill_name !== name)
            throw new Error('Invalid personal skill.');
          validate_skill_source(source);
        }
        if (shared_folder) shared.push(shared_folder);
        copies.push({ source, digest, name });
        present.set(digest, name);
      } catch (error) {
        if (error instanceof TransferInterrupted) throw error;
        issues.push(
          error instanceof SkillDownloadFailed
            ? name + ' was left out. ' + error.message
            : skill_issue(name, error),
        );
      }
    }
    await this.publish(copies);
    this.present = present;
    this.installed = version;
    this.shared = shared;
    this.issues = issues;
    for (const name of await readdir(this.folder).catch(() => [])) {
      if (!present.has(name) && /^[a-f0-9]{64}(\.part)?$/.test(name))
        await rm(join(this.folder, name), { force: true }).catch((error) =>
          console.warn('Skill cleanup failed', error),
        );
    }
  }
}
