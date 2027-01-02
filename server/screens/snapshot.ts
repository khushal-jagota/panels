import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ScreenManifest, ScreenMeta, ScreenPayload } from './contracts.ts';

const SCREEN_FOLDERS = ['web/dist', 'assets', 'static'] as const;
const PAYLOAD_CACHE_TTL_MS = 30_000;

interface ScreenIndex {
  root: string;
  manifest: ScreenManifest;
  digest: string;
}

function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function manifest_digest(manifest: ScreenManifest): string {
  return sha256(JSON.stringify(manifest));
}

async function index_snapshot(root: string): Promise<ScreenIndex | null> {
  try {
    const index = await lstat(join(root, 'web/dist/index.html'));
    if (!index.isFile()) throw new Error('The screen index must be a regular file.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!(await lstat(join(root, 'web'))).isDirectory())
    throw new Error('The screen web folder must be a regular directory.');
  const hashes = new Map<string, string>();
  async function collect(relative: string): Promise<void> {
    const path = join(root, relative);
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) throw new Error(`Screen snapshot refuses a link: ${relative}`);
    if (entry.isDirectory()) {
      for (const name of (await readdir(path)).sort()) {
        if (name.includes('\\')) throw new Error(`Invalid screen filename: ${name}`);
        await collect(`${relative}/${name}`);
      }
    } else if (entry.isFile()) hashes.set(relative, sha256(await readFile(path)));
    else throw new Error(`Screen snapshot refuses a non-file: ${relative}`);
  }
  for (const folder of SCREEN_FOLDERS) {
    try {
      await lstat(join(root, folder));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && folder !== 'web/dist') continue;
      throw error;
    }
    await collect(folder);
  }
  const paths = [...hashes.keys()].sort();
  const manifest: ScreenManifest = {
    version: 1,
    files: paths.map((path) => ({ path, sha256: hashes.get(path)! })),
  };
  return {
    root,
    manifest,
    digest: manifest_digest(manifest),
  };
}

async function build_payload(index: ScreenIndex): Promise<ScreenPayload | null> {
  const { root, manifest } = index;
  try {
    if (!(await lstat(join(root, 'web'))).isDirectory()) return null;
    const files: Record<string, string> = {};
    for (const file of manifest.files) {
      const full_path = join(root, file.path);
      const entry = await lstat(full_path);
      if (entry.isSymbolicLink() || !entry.isFile()) return null;
      const bytes = await readFile(full_path);
      if (sha256(bytes) !== file.sha256) return null;
      files[file.path] = bytes.toString('base64');
    }
    return { manifest, files };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function screen_digest(payload: ScreenPayload): string {
  return manifest_digest(payload.manifest);
}

export class ScreenSnapshots {
  private readonly copies = new Map<string, Promise<ScreenIndex | null>>();
  private readonly payloads = new Map<string, Promise<ScreenPayload | null>>();
  private readonly payload_timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly installed_root: string;
  private readonly waiting_root: () => string | null;
  constructor(installed_root: string, waiting_root: () => string | null = () => null) {
    this.installed_root = installed_root;
    this.waiting_root = waiting_root;
  }

  private evict_payload(root: string): void {
    const timer = this.payload_timers.get(root);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.payload_timers.delete(root);
    }
    this.payloads.delete(root);
  }

  private read(root: string): Promise<ScreenIndex | null> {
    let copy = this.copies.get(root);
    if (copy === undefined) {
      copy = index_snapshot(root).then(
        (value) => {
          if (value === null) this.copies.delete(root);
          return value;
        },
        (error: unknown) => {
          this.copies.delete(root);
          throw error;
        },
      );
      this.copies.set(root, copy);
    }
    return copy;
  }

  private read_payload(index: ScreenIndex): Promise<ScreenPayload | null> {
    const { root } = index;
    let payload = this.payloads.get(root);
    if (payload === undefined) {
      payload = build_payload(index).then(
        (value) => {
          if (value === null) {
            this.copies.delete(root);
            this.evict_payload(root);
          } else if (!this.copies.has(root)) {
            this.evict_payload(root);
          } else {
            const existing = this.payload_timers.get(root);
            if (existing !== undefined) clearTimeout(existing);
            const timer = setTimeout(() => {
              this.payload_timers.delete(root);
              this.payloads.delete(root);
            }, PAYLOAD_CACHE_TTL_MS);
            timer.unref();
            this.payload_timers.set(root, timer);
          }
          return value;
        },
        (error: unknown) => {
          this.evict_payload(root);
          throw error;
        },
      );
      this.payloads.set(root, payload);
    }
    return payload;
  }

  private async current_copies(): Promise<(ScreenIndex | null)[]> {
    const waiting = this.waiting_root();
    const roots = waiting === null ? [this.installed_root] : [this.installed_root, waiting];
    for (const root of this.copies.keys()) {
      if (!roots.includes(root)) {
        this.copies.delete(root);
        this.evict_payload(root);
      }
    }
    return Promise.all(
      roots.map((root) =>
        this.read(root).catch((error: unknown) => {
          if (root !== this.installed_root && (error as NodeJS.ErrnoException).code === 'ENOENT')
            return null;
          throw error;
        }),
      ),
    );
  }

  async meta(): Promise<ScreenMeta> {
    const [current, waiting] = await this.current_copies();
    return {
      screens: current ? { sha256: current.digest } : null,
      waiting_screens: waiting ? { sha256: waiting.digest } : null,
    };
  }

  async payload(digest: string): Promise<ScreenPayload | null> {
    if (!/^[a-f0-9]{64}$/.test(digest)) return null;
    const copies = await this.current_copies();
    const match = copies.find((copy) => copy !== null && copy.digest === digest);
    if (!match) return null;
    return this.read_payload(match);
  }
}
