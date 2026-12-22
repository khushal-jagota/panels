import { lstatSync, readlinkSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, resolve as absolute } from 'node:path';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import type {
  BackendCardSource,
  BackendSnapshot,
} from '../../../conversation/snapshot/contracts.ts';

// A stable launcher can point through a separate "current" link. A switch of that
// link changes neither the launcher nor the old target. Watch each link by name.
function watch_links(path: string, files: Set<string>) {
  let parent = '/';
  const parts = path.split('/').filter(Boolean);
  let links = 0;
  try {
    while (parts.length) {
      const file = join(parent, parts.shift()!);
      if (!lstatSync(file).isSymbolicLink()) {
        parent = file;
        continue;
      }
      if (++links > 40) return;
      files.add(file);
      parts.unshift(...absolute(parent, readlinkSync(file)).split('/').filter(Boolean));
      parent = '/';
    }
  } catch {
    // The launcher can disappear between the probe and watch registration.
  }
}

/** Watch names in their parent directories. The executable itself can be replaced by rename.
 * The launch check also covers filesystems that do not deliver watch events. */
export class VersionWatch {
  private readonly paths = new Map<BackendInstanceId, FSWatcher[]>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly controller = new AbortController();
  private readonly check: (key: BackendInstanceId, signal: AbortSignal) => Promise<void>;
  constructor(check: (key: BackendInstanceId, signal: AbortSignal) => Promise<void>) {
    this.check = check;
  }
  observe(source: BackendCardSource, card: BackendSnapshot, resolve: (path: string) => string) {
    const key = source.instance_id;
    const path = source.status.local_executable ?? card.executable_path;
    // A package manager can remove the launcher before it installs the replacement.
    // Keep its parent watch so recreation can restore a temporary missing card.
    if (!card.installed || !path || this.controller.signal.aborted) return;
    for (const watcher of this.paths.get(key) ?? []) watcher.close();
    const watchers: FSWatcher[] = [];
    this.paths.set(key, watchers);
    const resolved = resolve(path);
    const files = new Set([path, resolved]);
    if (path !== resolved) watch_links(path, files);
    // Managed launches use the immutable release path instead of the link.
    const managed = /^(.*\/share\/panels\/backends\/[^/]+)\/release-[^/]+\/bin\//.exec(path);
    if (managed?.[1]) files.add(join(managed[1], 'current'));
    const pkg = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(resolved)?.[1];
    if (pkg) {
      files.add(pkg);
      files.add(join(pkg, 'package.json'));
    }
    const event = (kind: string) => {
      // A replacement can keep the same version. Move direct watches to the new
      // inode even if the version comparison does not request another snapshot.
      if (kind === 'rename' && this.paths.get(key) === watchers) {
        this.observe(source, card, resolve);
      }
      this.schedule(key);
    };
    // kqueue can miss in-place writes when only the parent is watched. Watch the
    // file inode too. Its parent still reports replacements and lets us reattach.
    for (const file of [resolved, ...(pkg ? [join(pkg, 'package.json')] : [])]) {
      try {
        const watcher = watch(file, { persistent: false }, event);
        watcher.on('error', () => watcher.close());
        watchers.push(watcher);
      } catch {
        // The parent watch below covers a temporary removal.
      }
    }
    for (const file of files) {
      try {
        const watcher = watch(dirname(file), { persistent: false }, (kind, name) => {
          if (!name || name === basename(file)) event(kind);
        });
        watcher.on('error', () => watcher.close());
        watchers.push(watcher);
      } catch {
        // The parent can vanish mid-upgrade. The next launch checks again.
      }
    }
  }
  schedule(key: BackendInstanceId) {
    if (this.controller.signal.aborted) return;
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        const previous = this.pending.get(key);
        const task = Promise.resolve(previous)
          .then(async () => {
            if (!this.controller.signal.aborted) await this.check(key, this.controller.signal);
          })
          .catch(() => {
            if (!this.controller.signal.aborted)
              console.warn('Could not check a backend change', key);
          });
        this.pending.set(key, task);
        void task.then(() => {
          if (this.pending.get(key) === task) this.pending.delete(key);
        });
      }, 250).unref(),
    );
  }
  async stop() {
    this.controller.abort();
    for (const watchers of this.paths.values()) for (const watcher of watchers) watcher.close();
    for (const timer of this.timers.values()) clearTimeout(timer);
    await Promise.all(this.pending.values());
  }
}
