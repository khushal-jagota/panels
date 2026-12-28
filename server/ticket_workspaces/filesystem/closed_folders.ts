import { constants, fstatSync } from 'node:fs';
import { chmod, lstat, open, readdir } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import {
  chmod_relative,
  close_native_descriptor,
  directory_open_flags,
  open_directory_descriptor,
  open_relative,
  read_directory_names,
  stat_darwin_entry,
} from '../../executor/machine/platform.ts';

// Linux fcntl.h. Node does not export it. It opens a folder that gives no read right.
const O_PATH = 0o10000000;

const closed_to_us = (entry: { mode: number; uid: number }) =>
  (entry.mode & 0o700) !== 0o700 && entry.uid === process.getuid?.();
const opened_mode = (mode: number) => (mode & 0o7777) | 0o700;

/**
 * Gives our own user full rights to its own folders below `root`, and follows no link. They stay
 * open, because Git leaves out what it cannot read and still reports a clean checkout.
 */
export async function open_closed_folders(root: string, signal?: AbortSignal): Promise<void> {
  if (process.platform === 'linux') await open_linux(root, signal);
  else if (process.platform === 'darwin') await open_darwin(root, signal);
}

async function open_linux(root: string, signal?: AbortSignal): Promise<void> {
  const { dev } = await lstat(root);
  async function visit(path: string): Promise<void> {
    signal?.throwIfAborted();
    const entry = await open(path, O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const held = `/proc/self/fd/${entry.fd}`;
      const info = await entry.stat();
      if (info.dev !== dev) return;
      if (closed_to_us(info)) await chmod(held, opened_mode(info.mode));
      for (const child of await readdir(held, { withFileTypes: true }))
        if (child.isDirectory()) await visit(`${held}/${child.name}`);
    } finally {
      await entry.close();
    }
  }
  await visit(root);
}

async function open_darwin(root: string, signal?: AbortSignal): Promise<void> {
  const top = open_directory_descriptor(root);
  try {
    const { dev } = fstatSync(top);
    async function visit(directory: number): Promise<void> {
      for (const name of read_directory_names(directory)) {
        await setImmediate(undefined, { signal });
        const info = stat_darwin_entry(directory, name);
        if ((info.mode & constants.S_IFMT) !== constants.S_IFDIR || info.dev !== dev) continue;
        if (closed_to_us(info)) chmod_relative(directory, name, opened_mode(info.mode));
        const child = open_relative(directory, name, directory_open_flags);
        try {
          await visit(child);
        } finally {
          close_native_descriptor(child);
        }
      }
    }
    await visit(top);
  } finally {
    close_native_descriptor(top);
  }
}
