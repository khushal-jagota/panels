import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomic_write_json } from '../environments/updates/attempts.ts';
import { MEMORY_COPY, MEMORY_FOLDER } from './configuration.ts';
import type { MemoryChoices, MemoryState } from './contracts.ts';

/** Everything of the memory is in one private folder beside the database of the home. */
export class MemoryFolder {
  readonly root: string;
  constructor(database_path: string) {
    this.root = join(dirname(database_path), MEMORY_FOLDER);
  }
  get database() {
    return join(this.root, 'database');
  }
  /** GBRAIN_HOME: a full path that never moves and that only this memory uses. */
  get brain() {
    return join(this.root, 'brain');
  }
  get pages() {
    return join(this.root, 'pages');
  }
  get audit() {
    return join(this.root, 'audit');
  }
  get temporary() {
    return join(this.root, 'tmp');
  }
  get logs() {
    return join(this.root, 'logs');
  }
  /** The backup of the home holds only this copy, never a running database. */
  get copy() {
    return join(dirname(this.root), MEMORY_COPY);
  }
  get copy_before_update() {
    return join(this.root, 'copy-before-update');
  }
  /** A restore leaves this file, so the next start loads the copy. */
  get load_copy_mark() {
    return join(this.root, 'load-copy');
  }
  get choices_file() {
    return join(this.root, 'choices.json');
  }
  get state_file() {
    return join(this.root, 'state.json');
  }

  make(): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    for (const path of [this.brain, this.pages, this.audit, this.temporary, this.logs])
      mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  read_choices(): MemoryChoices | null {
    return read_json<MemoryChoices>(this.choices_file);
  }
  read_state(): MemoryState | null {
    return read_json<MemoryState>(this.state_file);
  }
  write_choices(choices: MemoryChoices): void {
    this.make();
    atomic_write_json(this.choices_file, { ...choices });
  }
  write_state(state: MemoryState): void {
    this.make();
    atomic_write_json(this.state_file, { ...state });
  }
}
function read_json<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null;
}
