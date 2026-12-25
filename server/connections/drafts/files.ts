/** The home keeps the files of a draft as long as the draft can still go out. */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import type { ServiceFiles } from '../files/index.ts';
import type { Draft, DraftFile } from './data.ts';

type Input = Draft['input'];
type Owner = RequestContext['principal'];

export class DraftFiles {
  private readonly folder: string;
  private readonly files: ServiceFiles;
  /** Copies that no saved draft names yet. */
  private readonly saving = new Set<string>();
  constructor(directory: string, files: ServiceFiles) {
    this.folder = join(directory, 'drafts');
    this.files = files;
  }
  path(file: DraftFile): string {
    return join(this.folder, file.copy);
  }
  /** `save` writes the draft that names the copies. */
  async keep<T>(owner: Owner, input: Input, save: (files: DraftFile[]) => T): Promise<T> {
    const copies: string[] = [];
    try {
      return save(await this.copy(owner, input, copies));
    } finally {
      for (const copy of copies) this.saving.delete(copy);
    }
  }
  private async copy(owner: Owner, input: Input, copies: string[]): Promise<DraftFile[]> {
    const ids = this.files.stored_in(input);
    if (ids.length) await mkdir(this.folder, { recursive: true, mode: 0o700 });
    return await Promise.all(
      ids.map(async (file_id) => {
        const { path, name } = this.files.open(owner, file_id);
        const file = { file_id, copy: randomUUID(), name };
        const target = join(this.folder, file.copy);
        copies.push(file.copy);
        this.saving.add(file.copy);
        await copyFile(path, target, constants.COPYFILE_FICLONE);
        return { ...file, byte_count: (await stat(target)).size };
      }),
    );
  }
  /** Gives each copy to the connector again. An ID inside a longer text stays as the User read it. */
  async hand_out(owner: Owner, { input, files }: Draft): Promise<Input> {
    const given = new Map<string, string>();
    for (const file of files) {
      await stat(this.path(file)).catch(() => {
        throw new PlannerError('validation', `The file ${file.name} is gone.`);
      });
      const { fileId } = await this.files.give_to_connector(owner, this.path(file), file.name);
      given.set(file.file_id, fileId);
    }
    return JSON.parse(JSON.stringify(input), (_key, value: unknown) =>
      typeof value === 'string' ? (given.get(value) ?? value) : value,
    ) as Input;
  }
  /** Removes each copy that no draft needs now. */
  async keep_only(needed_now: () => ReadonlySet<string>): Promise<void> {
    const copies = await readdir(this.folder).catch(() => []);
    // Asked after the list, so a copy that was saved in between is not removed.
    const needed = new Set([...needed_now(), ...this.saving]);
    for (const copy of copies)
      if (!needed.has(copy)) await rm(join(this.folder, copy), { force: true });
  }
}
