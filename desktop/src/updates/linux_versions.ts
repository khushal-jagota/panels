import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readdirSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { INSTALLED_NAMES as names } from '../installation_names';
import { desktopRelease, installedAtLeast } from './logic';

export const program = names.linux_app.newest;
export const packaged = join('/opt', program);
export const start = join(packaged, names.linux_app_launcher.newest);

function valid(version: unknown): version is string {
  return typeof version === 'string' && !!desktopRelease('desktop-v' + version, false, false);
}

export function release(folder: string) {
  const { version, bridge } = JSON.parse(readFileSync(join(folder, names.linux_app_release.newest), 'utf8'));
  if (!valid(version) || !Number.isSafeInteger(bridge) || bridge < 1) throw Error('Invalid app version.');
  return { version, bridge: bridge as number };
}

interface State {
  good: string | null;
  previous: string | null;
  refused: string | null;
  trying: string | null;
  starts: number;
  owner: number | null;
  timedOut?: string;
}

function sync(path: string) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function privateFolder(path: string) {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid!() || (info.mode & 0o077))
    throw Error('The update folder is not private.');
}

export class LinuxVersions {
  readonly root = join(userInfo().homedir, names.linux_app_data.newest);
  readonly versions = join(this.root, names.linux_app_versions.newest);
  readonly staging = join(this.versions, names.linux_app_staging.newest);
  private readonly link = join(this.root, names.linux_app_link.newest);
  private readonly record = join(this.root, names.linux_app_state.newest);
  private readonly packageVersion = release(packaged).version;
  private state: State = { good: null, previous: null, refused: null, trying: null, starts: 0, owner: null };

  constructor() {
    for (const dir of [this.root, this.versions]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      privateFolder(dir);
    }
    const info = lstatSync(this.record, { throwIfNoEntry: false });
    if (!info) {
      if (lstatSync(this.link, { throwIfNoEntry: false })) throw Error('Missing update record.');
      return;
    }
    if (!info.isFile() || info.uid !== process.getuid!() || (info.mode & 0o077)) throw Error('Invalid update record.');
    const data = JSON.parse(readFileSync(this.record, 'utf8'));
    if (Object.keys(data).length !== (data.timedOut === undefined ? 6 : 7) ||
        (data.timedOut !== undefined && !valid(data.timedOut)) ||
        [data.good, data.previous, data.refused, data.trying].some(v => v !== null && !valid(v)) ||
        ![0, 1, 2].includes(data.starts) || (data.trying
          ? !Number.isSafeInteger(data.owner) || data.owner < 2
          : data.starts !== 0 || data.owner !== null) ||
        (data.previous && (!data.good || installedAtLeast(data.previous, data.good))) ||
        (data.trying && data.good && installedAtLeast(data.good, data.trying)))
      throw Error('Unknown update record.');
    this.state = data;
  }

  // Serialize selection across simultaneous menu launches. Lock the directory itself.
  static locked<T>(action: (versions: LinuxVersions) => T): T {
    const fd = openSync(new LinuxVersions().root, 'r');
    try {
      execFileSync('/usr/bin/flock', ['-w', '5', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
      return action(new LinuxVersions());
    } finally { closeSync(fd); }
  }

  static reset() {
    const root = join(userInfo().homedir, names.linux_app_data.newest);
    const info = lstatSync(root);
    if (!info.isDirectory() || info.uid !== process.getuid!()) throw Error('Invalid update folder.');
    chmodSync(root, 0o700);
    const versions = join(root, names.linux_app_versions.newest);
    const dir = lstatSync(versions, { throwIfNoEntry: false });
    if (dir) {
      if (!dir.isDirectory() || dir.uid !== process.getuid!()) throw Error('Invalid copies folder.');
      chmodSync(versions, 0o700);
      for (const name of readdirSync(versions)) {
        if (valid(name) || name === names.linux_app_staging.newest)
          execFileSync('/bin/rm', ['-rf', '--', join(versions, name)]);
      }
    }
    for (const name of [names.linux_app_link, names.linux_app_state])
      rmSync(join(root, name.newest), { force: true });
    sync(root);
  }

  get pendingProgram() {
    const { starts, trying } = this.state;
    return starts && trying ? join(this.versions, trying, program) : null;
  }

  get owner() {
    return this.state.owner;
  }

  private save() {
    const next = this.record + '.new';
    rmSync(next, { force: true });
    writeFileSync(next, JSON.stringify(this.state), { flag: 'wx', mode: 0o600 });
    sync(next);
    renameSync(next, this.record);
    sync(this.root);
  }

  private point(version: string | null) {
    if (version) {
      const next = this.link + '.new';
      rmSync(next, { force: true });
      symlinkSync(join(names.linux_app_versions.newest, version), next);
      renameSync(next, this.link);
    } else rmSync(this.link, { force: true });
    sync(this.root);
  }

  static wasRefused(version: string): boolean {
    try {
      return new LinuxVersions().state.refused === version;
    } catch {
      // A damaged record cannot confirm a rollback.
      return false;
    }
  }

  canOffer(version: string): boolean {
    return valid(version) && ![this.packageVersion, this.state.good, this.state.refused]
      .some(v => v && installedAtLeast(v, version));
  }

  trialFailure(version: string, failure: { killed?: boolean, signal?: string | null, code?: number | string | null }) {
    if (!failure.killed && !failure.signal) {
      // A failure to spawn the trial says nothing about the version.
      if (typeof failure.code === 'number') this.reject(version);
      return;
    }
    if (this.state.timedOut === version) return this.reject(version);
    this.state.timedOut = version;
    this.save();
  }

  reject(version: string) {
    delete this.state.timedOut;
    if (this.canOffer(version)) this.state.refused = version;
    this.state.trying = null;
    this.state.owner = null;
    this.state.starts = 0;
    this.save();
  }

  stage(version: string) {
    if (!this.canOffer(version) || release(this.staging).version !== version) throw Error('Unexpected Linux app version.');
    const folder = join(this.versions, version);
    renameSync(this.staging, folder);
    // Flush the entire tree before either the record or the link can name it.
    execFileSync('/usr/bin/sync', ['-f', this.versions]);
    delete this.state.timedOut;
    this.state.trying = version;
    this.state.owner = process.pid;
    this.state.starts = 0;
    this.save();
    this.point(version);
  }

  checkStaging(version: string) {
    this.check(version, this.staging);
  }

  private check(version: string, folder = join(this.versions, version)) {
    privateFolder(folder);
    const bad = execFileSync('/usr/bin/find', [folder, '(', '!', '-uid', String(process.getuid!()), '-o',
      '-type', 'd', '-perm', '/077', '-o', '-type', 'f', '-perm', '/022', '-o',
      '!', '-type', 'd', '!', '-type', 'f', ')', '-print', '-quit']);
    const binary = lstatSync(join(folder, program));
    if (bad.length || release(folder).version !== version || !binary.isFile() ||
        !binary.size || !(binary.mode & 0o100)) throw Error('The app files are not private or complete.');
    return folder;
  }

  select(): string {
    const s = this.state;
    const link = lstatSync(this.link, { throwIfNoEntry: false });
    if (link && (!link.isSymbolicLink() || link.uid !== process.getuid!())) throw Error('Invalid update link.');
    const target = link && readlinkSync(this.link);
    const points = (v: string | null) => v && target === join(names.linux_app_versions.newest, v);
    if (s.trying && points(s.trying) && this.canOffer(s.trying)) {
      if (s.starts < 2) {
        const folder = this.check(s.trying);
        s.starts++;
        s.owner = process.pid;
        this.save();
        return folder;
      }
      this.point(s.good);
      this.reject(s.trying);
    } else if (target ? !points(s.good) && !points(s.trying) : s.good) {
      throw Error('The update link does not match the saved version.');
    } else if (s.trying) {
      // Power failed before the link switch, or a newer package superseded it.
      if (s.starts === 2) s.refused = s.trying;
      this.point(s.good);
      s.trying = null;
      s.owner = null;
      s.starts = 0;
      this.save();
    }
    return s.good && !installedAtLeast(this.packageVersion, s.good) ? this.check(s.good) : packaged;
  }

  markGood(version: string) {
    const s = this.state;
    if (s.trying === version) {
      s.previous = s.good;
      s.good = version;
      s.trying = null;
      s.owner = null;
      s.starts = 0;
      this.save();
    }
  }

  shown(version: string) {
    this.markGood(version);
    const s = this.state;
    if (s.previous && installedAtLeast(this.packageVersion, s.previous)) {
      s.previous = null;
      this.save();
    }
    for (const name of readdirSync(this.versions)) {
      if (name === names.linux_app_staging.newest ||
          (valid(name) && ![version, s.good, s.previous, s.trying].includes(name)))
        execFileSync('/bin/rm', ['-rf', join(this.versions, name)]);
    }
  }
}
