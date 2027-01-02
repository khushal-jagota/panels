import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomic_write_json } from '../environments/updates/attempts.ts';
import { INSTALLED_NAMES } from '../installation/names.ts';
import type { MacSourceChoices, MemoryChoices, MemoryState } from './contracts.ts';

const new_state = (): MemoryState => ({
  database_password: randomBytes(24).toString('hex'),
  gbrain_token: null,
  gbrain_version: null,
  applied_settings: {},
  search_key: null,
  applied_search_service: null,
  applied_search_key: null,
  database_is_changing: false,
  next_night: null,
  last_night: null,
  health_unknown: false,
  health_problem: false,
  on_since: null,
});

/** Everything of the memory is in one private folder beside the database of the home. */
export class MemoryFolder {
  readonly root: string;
  constructor(database_path: string) {
    this.root = join(dirname(database_path), 'memory');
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
  /** The pictures that GBrain keeps beside its pages. */
  get files() {
    return join(this.root, 'files');
  }
  /** Pages of the outside sources that GBrain cannot read itself. GBrain keeps a page without its file. */
  get outside_pages() {
    return join(this.root, 'outside-pages');
  }
  get audit() {
    return join(this.root, 'audit');
  }
  get temporary() {
    return join(this.root, 'tmp');
  }
  /** The programs of the release that ran last, unpacked. */
  get programs() {
    return join(this.root, 'programs');
  }
  /** Each file as it came. Apart from the unpacked ones, because the backup takes the first of those. */
  get packed_programs() {
    return join(this.root, INSTALLED_NAMES.memory_packed_programs_folder.newest);
  }
  get logs() {
    return join(this.root, 'logs');
  }
  /** The backup of the home holds only this copy, never a running database. */
  get copy() {
    return join(this.root, 'copy');
  }
  get copy_before_update() {
    return join(this.root, 'copy-before-update');
  }
  /** The start of the name. The time of each copy follows. */
  get copy_before_going_back() {
    return join(this.root, 'copy-before-going-back');
  }
  /** GBrain's files of a mailbox or a repository. It refuses files that are newer than its database. */
  get clones() {
    return join(this.brain, '.gbrain/clones');
  }
  /** A restore leaves this file, so the next start loads the copy. */
  get load_copy_mark() {
    return join(this.root, 'load-copy');
  }
  /** The next start loads the copy. A moved home has no state yet. */
  get loads_copy(): boolean {
    return (
      existsSync(this.load_copy_mark) ||
      (!this.read_state()?.gbrain_version && existsSync(join(this.copy, 'database.dump')))
    );
  }
  /** The last try for a new copy failed, so the copy is older. */
  get copy_failed_mark() {
    return join(this.root, 'copy-failed');
  }
  /** While an agent works in the pages that guide the work, their texts from before. */
  get pages_before_agent() {
    return join(this.root, 'pages-before-agent.json');
  }
  get copy_lock() {
    return join(this.root, 'copy.lock');
  }
  get choices_file() {
    return join(this.root, 'choices.json');
  }
  get mac_sources_file() {
    return join(this.root, 'mac-sources.json');
  }
  get state_file() {
    return join(this.root, 'state.json');
  }

  make(): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    for (const name of ['brain', 'pages', 'files', 'audit', 'temporary', 'logs'] as const)
      mkdirSync(this[name], { recursive: true, mode: 0o700 });
  }
  read_choices(): MemoryChoices | null {
    const saved = read_json<MemoryChoices>(this.choices_file);
    // What each switch means in choices that were saved before it.
    return (
      saved && {
        ...{
          brings_at_start: true,
          brings_with_messages: true,
          suggests_claims: false,
          publish_skills: true,
          publish_advisor: true,
          saves_during_chat: false,
        },
        ...saved,
      }
    );
  }
  /** Only old files can have a model without its account. Keep even a removed ID. */
  upgrade_accounts(previous: (program: string) => string): void {
    const saved = read_json<MemoryChoices>(this.choices_file);
    if (!saved) return;
    const updated = { ...saved };
    let changed = false;
    for (const key of ['notes_model', 'memory_model', 'deep_model', 'subagent_model'] as const) {
      const choice = saved[key];
      if (choice && choice.account_id == null) {
        updated[key] = { ...choice, account_id: previous(choice.backend_key) };
        changed = true;
      }
    }
    if (changed) this.write_choices(updated);
  }
  read_state(): MemoryState | null {
    return read_json<MemoryState>(this.state_file);
  }
  read_copy_facts(copy: string): CopyFacts | null {
    return read_json<CopyFacts>(join(copy, 'version.json'));
  }
  write_choices(choices: MemoryChoices): void {
    this.make();
    atomic_write_json(this.choices_file, { ...choices });
  }
  read_mac_sources(): MacSourceChoices {
    return read_json<MacSourceChoices>(this.mac_sources_file) ?? {};
  }
  /** Each part of the memory keeps its own fields in this one file. */
  change_state(change: Partial<MemoryState>): MemoryState {
    const state = { ...(this.read_state() ?? new_state()), ...change };
    this.make();
    atomic_write_json(this.state_file, { ...state });
    return state;
  }
}
/** What a copy says about itself. */
export interface CopyFacts {
  readonly gbrain_version: string | null;
  readonly copied_at: string;
}
function read_json<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null;
}
