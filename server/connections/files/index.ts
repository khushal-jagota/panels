/** Files from and for the tools of a service. Only the agent that asked, and the User, get one. */
import { has_user_rights } from '../../core/authority/user_rights.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { is_record } from '../../core/records.ts';
import { MAXIMUM_ANSWER_BYTES, MAXIMUM_FILE_BYTES, FILE_SECONDS } from '../configuration.ts';
import type { ConnectorClient } from '../connector/client.ts';
import type { ActionResult } from '../contracts.ts';
import { CONNECTOR_FILE_LINK, FILE_ID } from './logic/links.ts';

type Owner = RequestContext['principal'];
interface Upload {
  owner: Owner;
  path: string;
  name: string;
  size: number;
  started_at: number;
}
export interface FilePartSent {
  /** Null starts a file. */
  upload_id: string | null;
  name: string;
  base64: string;
  last: boolean;
}
export type FilePartReceived =
  { upload_id: string } | { file: { fileId: string; name: string }; size: number };
export interface ServiceFilesRuntime {
  readonly database: Database;
  readonly client: ConnectorClient;
  /** The connector keeps each file here for one day. */
  readonly directory: string;
  now(): number;
}
/** Also inside a link. */
const FILE_IDS = /(?<![0-9a-z])[0-9a-f]{32}(?:\.[a-z0-9]{1,16})?(?![0-9a-z])/g;
const FILE_LINK = '/files/connections/';

export class ServiceFiles {
  private readonly runtime: ServiceFilesRuntime;
  private readonly uploads = new Map<string, Upload>();
  constructor(runtime: ServiceFilesRuntime) {
    this.runtime = runtime;
    // Nothing comes in yet, so each file here is from a home that stopped.
    rmSync(this.incoming, { recursive: true, force: true });
  }
  private get incoming(): string {
    return join(this.runtime.directory, 'incoming');
  }
  private stored(file_id: string): string {
    return join(this.runtime.directory, 'files', file_id);
  }
  /** The first owner stays, so a service that repeats a link gives nobody else the file. */
  private own(owner: Owner, file_id: string, name: string): void {
    const now = this.runtime.now();
    this.runtime.database.write((tx) => {
      tx.run('DELETE FROM connection_files WHERE created_at<?', [now - FILE_SECONDS]);
      tx.run(
        'INSERT OR IGNORE INTO connection_files(file_id,owner_kind,owner_id,name,created_at) VALUES(?,?,?,?,?)',
        [file_id, owner.kind, owner.id, name, now],
      );
    });
  }
  /** The path of a file on the home, for a caller that can have it. */
  open(caller: Owner, file_id: string): { path: string; name: string } {
    const row = this.runtime.database.read((sql) =>
      sql.get<{ owner_kind: string; owner_id: string; name: string }>(
        'SELECT owner_kind,owner_id,name FROM connection_files WHERE file_id=?',
        [file_id],
      ),
    );
    if (!row)
      throw new PlannerError('not_found', 'This file is gone. A service file stays for one day.');
    if (!has_user_rights(caller) && (caller.kind !== row.owner_kind || caller.id !== row.owner_id))
      throw new PlannerError('agent_forbidden', 'Only the agent that asked can get this file.');
    return { path: this.stored(file_id), name: row.name };
  }

  /**
   * Makes a result ready for its agent. A link of the connector opens nowhere, so it becomes a link
   * of the home. A machine cannot carry a very large answer, so that becomes a file.
   */
  async hand_over(
    owner: Owner,
    answer: ActionResult,
    connectorLinks = true,
  ): Promise<ActionResult> {
    if (answer.state !== 'done') return answer;
    let text = JSON.stringify(answer.result) ?? 'null';
    if (connectorLinks)
      for (const file_id of new Set(
        [...text.matchAll(CONNECTOR_FILE_LINK)].map((link) => link[1]!),
      )) {
        const about = await readFile(this.stored(file_id) + '.meta.json', 'utf8').catch(() => null);
        if (about === null) continue;
        this.own(owner, file_id, String((JSON.parse(about) as { name: unknown }).name));
        text = text.replace(CONNECTOR_FILE_LINK, (link, id: string) =>
          id === file_id ? FILE_LINK + id : link,
        );
      }
    if (Buffer.byteLength(text) <= MAXIMUM_ANSWER_BYTES)
      return { state: 'done', result: JSON.parse(text) as unknown };
    // The action is done, so a fault here must not say that it failed.
    try {
      const file = await this.save(owner, 'result.json', text);
      return {
        state: 'done',
        result: {
          result_file: FILE_LINK + file.fileId,
          note: 'This is done. The result is large, so it is in a file. Get it with `panels file get`.',
        },
      };
    } catch (error) {
      console.warn('a large service result could not be saved', String(error));
      return {
        state: 'done',
        result: { note: 'This is done, but its result was too large to keep. Do not do it again.' },
      };
    }
  }
  forget(file: string) {
    if (!FILE_ID.test(file)) return;
    this.runtime.database.write((tx) =>
      tx.run('DELETE FROM connection_files WHERE file_id=?', [file]),
    );
    rmSync(this.stored(file), { force: true });
    rmSync(this.stored(file) + '.meta.json', { force: true });
  }
  async save(owner: Owner, name: string, text: string | Buffer) {
    const path = await this.waiting_path();
    try {
      await writeFile(path, text, { mode: 0o600 });
      return await this.give_to_connector(owner, path, name);
    } finally {
      await rm(path, { force: true });
    }
  }
  private async waiting_path(): Promise<string> {
    await mkdir(this.incoming, { recursive: true, mode: 0o700 });
    return join(this.incoming, randomUUID());
  }
  private async give_to_connector(owner: Owner, path: string, name: string) {
    const { fileId } = await this.runtime.client.save_file(path, name);
    this.own(owner, fileId, name);
    return { fileId, name };
  }

  /** A file comes in parts, because a machine relays an agent's requests as small JSON. */
  async receive(owner: Owner, part: FilePartSent): Promise<FilePartReceived> {
    await this.end_old_uploads();
    const upload_id = part.upload_id ?? randomUUID();
    const upload =
      part.upload_id === null
        ? {
            owner,
            path: await this.waiting_path(),
            name: basename(part.name),
            size: 0,
            started_at: this.runtime.now(),
          }
        : this.uploads.get(upload_id);
    if (!upload || upload.owner.kind !== owner.kind || upload.owner.id !== owner.id)
      throw new PlannerError('not_found', 'This upload ended. Start it again.');
    this.uploads.set(upload_id, upload);
    const bytes = Buffer.from(part.base64, 'base64');
    upload.size += bytes.length;
    let finished = part.last;
    try {
      if (upload.size > MAXIMUM_FILE_BYTES) {
        finished = true;
        throw new PlannerError('validation', 'A file for a service can have at most 100 MB.');
      }
      await appendFile(upload.path, bytes, { mode: 0o600 });
      if (!part.last) return { upload_id };
      const file = await this.give_to_connector(owner, upload.path, upload.name);
      return { file, size: upload.size };
    } finally {
      if (finished) await this.end_upload(upload_id, upload);
    }
  }
  private async end_upload(upload_id: string, { path }: Upload): Promise<void> {
    this.uploads.delete(upload_id);
    await rm(path, { force: true });
  }
  private async end_old_uploads(): Promise<void> {
    for (const [id, upload] of this.uploads)
      if (upload.started_at < this.runtime.now() - FILE_SECONDS) await this.end_upload(id, upload);
  }

  /**
   * The connector takes a file by its ID in any field, at any depth, and it takes a name from the
   * same object. So each ID of a stored file is looked up. An agent can send only its own files, and
   * the card shows the name that the home knows.
   */
  name_files<T>(owner: Owner, input: T): T {
    if (typeof input === 'string') {
      for (const [file_id] of input.matchAll(FILE_IDS))
        if (this.is_stored(file_id)) this.open(owner, file_id);
      return input;
    }
    if (Array.isArray(input)) return input.map((item) => this.name_files(owner, item)) as T;
    if (!is_record(input)) return input;
    const named = Object.fromEntries(
      Object.entries(input).map(([key, value]) => [key, this.name_files(owner, value)]),
    );
    // The connector ignores spaces around an ID.
    const file_id = typeof named.fileId === 'string' ? named.fileId.trim() : '';
    if (FILE_ID.test(file_id) && this.is_stored(file_id)) {
      named.fileId = file_id;
      named.name = this.open(owner, file_id).name;
    }
    return named as T;
  }
  /**
   * A tool that takes the ID beside its other fields refuses a name there, and sends the name of
   * the stored file. The card still showed that name.
   */
  without_shown_name(input: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    const { name: _shown, ...sent } = input;
    const { fileId } = input;
    return typeof fileId === 'string' && FILE_ID.test(fileId) && this.is_stored(fileId)
      ? sent
      : input;
  }
  /** Other services also have IDs of 32 such characters, and those stay as they are. */
  private is_stored(file_id: string): boolean {
    return (
      existsSync(this.stored(file_id)) ||
      this.runtime.database.read((sql) =>
        sql.get('SELECT 1 FROM connection_files WHERE file_id=?', [file_id]),
      ) !== undefined
    );
  }
}
