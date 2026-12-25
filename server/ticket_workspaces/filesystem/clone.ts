import { rm } from 'node:fs/promises';
import type { WorkspaceOptions } from '../contracts.ts';
import { link_mirror_packs, with_mirror } from './mirror.ts';
import { git } from './shared.ts';

/** Clones from origin into `temporary`. `target` names the source for a person who reads a failure. */
export async function clone_from_origin(
  root: string,
  repository_url: string,
  temporary: string,
  start: readonly string[],
  target: string,
  options: WorkspaceOptions,
): Promise<void> {
  const clone = (mirror: string | null) =>
    git(
      root,
      [
        ...['clone', '--filter=blob:none', '--no-local'],
        ...(mirror === null ? [] : ['--reference', mirror]),
        ...start,
        ...['--', repository_url, temporary],
      ],
      options,
    );
  const clone_through_mirror = () =>
    with_mirror(repository_url, options, async (mirror) => {
      const result = await clone(mirror);
      if (mirror === null || result.returncode) return result;
      try {
        await link_mirror_packs(mirror, temporary, options);
        return result;
      } catch (error) {
        options.signal?.throwIfAborted();
        // Without the links the clone still borrows from the mirror. Clone again from origin
        // alone: a slim partial clone that needs no mirror.
        console.warn('Ticket clone cannot link the Project mirror; cloning from origin', error);
        await rm(temporary, { recursive: true, force: true });
        return clone(null);
      }
    });
  let cloned = await clone_through_mirror();
  if (cloned.returncode) {
    let explained = await options.git_execution?.explain_refused_clone?.(
      repository_url,
      cloned.stderr,
    );
    if (explained === 'retry') {
      cloned = await clone_through_mirror();
      explained = cloned.returncode
        ? await options.git_execution?.explain_refused_clone?.(repository_url, cloned.stderr)
        : null;
    }
    if (explained != null && explained !== 'retry') throw new Error(explained.sentence);
  }
  if (cloned.returncode) {
    const detail = cloned.stderr.trim();
    throw new Error(
      detail
        ? `Cannot clone the Project repository ${target}: ${detail}`
        : `Cannot clone the Project repository ${target}; check remote access and branch`,
    );
  }
}
