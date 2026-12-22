/** Adapted from T3 Code 75e4ceb96489a2fe92c710c79dbea59778cccfd1.
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: ./T3-LICENSE.
 */
import * as NodeFSP from 'node:fs/promises';
import type { Dirent } from 'node:fs';

import type { LineTranscriptParser } from '../../drivers/core/usage.ts';
import { TRANSCRIPT_CHUNK_BYTES } from './configuration.ts';

import type { UsageRecord } from './usageTranscripts.ts';

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

export interface TranscriptFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

/**
 * Resume only when the bytes before resumeOffset still match the guard hash, or a rotated or
 * rewritten file silently corrupts usage totals.
 */
export interface TranscriptParsePosition {
  readonly resumeOffset: number;
  readonly guardLength: number;
  readonly guardHash: number;
  readonly state: unknown;
}

export interface TranscriptParseResult {
  readonly records: readonly UsageRecord[];
  /**
   * `position` deliberately excludes the unterminated trailing segment behind `tailRecords`, so
   * the next scan re-reads it once the writer finishes the line.
   */
  readonly tailRecords: readonly UsageRecord[];
  readonly position: TranscriptParsePosition;
  readonly resumed: boolean;
}

export const GUARD_LENGTH = 64;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

function fnv1a(buffer: Buffer): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < buffer.length; index += 1) {
    hash ^= buffer[index]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export async function listTranscriptFiles(
  root: string,
  sinceMs: number,
  options?: { readonly fileName?: string; readonly extension?: string },
): Promise<readonly TranscriptFile[]> {
  const found: TranscriptFile[] = [];
  const fileName = options?.fileName;
  const extension = options?.extension ?? '.jsonl';

  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = [];
      const opened = await NodeFSP.opendir(dir);
      // opendir retains native scandir order. readdir sorts names in libuv.
      for await (const entry of opened) entries.push(entry);
    } catch (error) {
      if (!missing(error))
        console.warn(`usage transcript directory ${dir} could not be read`, error);
      return;
    }
    for (const entry of entries) {
      // Retain '..' until the filesystem follows symlinks.
      const child = dir.endsWith('/') ? dir + entry.name : dir + '/' + entry.name;
      if (entry.isDirectory()) {
        await walk(child);
        continue;
      }
      if (fileName !== undefined) {
        if (entry.name !== fileName) continue;
      } else if (!entry.name.endsWith(extension)) {
        continue;
      }
      try {
        const stats = await NodeFSP.stat(child, { bigint: true });
        // Divide integer nanoseconds before conversion to preserve sub-millisecond precision.
        const mtimeMs =
          Number(stats.mtimeNs / 1_000_000n) + Number(stats.mtimeNs % 1_000_000n) / 1_000_000;
        if (mtimeMs >= sinceMs) {
          found.push({ path: child, size: Number(stats.size), mtimeMs });
        }
      } catch (error) {
        if (!missing(error)) console.warn(`usage transcript ${child} could not be stat'd`, error);
      }
    }
  };

  await walk(root);
  return found;
}

export async function readDirectoryVolumeId(path: string): Promise<string> {
  try {
    const stats = await NodeFSP.stat(path, { bigint: true });
    return `${stats.dev}:${stats.ino}`;
  } catch (error) {
    if (!missing(error))
      console.warn(`usage transcript directory ${path} could not be stat'd`, error);
    return '';
  }
}

async function guardMatches(
  handle: NodeFSP.FileHandle,
  position: TranscriptParsePosition,
): Promise<boolean> {
  if (position.guardLength <= 0 || position.guardLength > GUARD_LENGTH) return false;
  try {
    const window = Buffer.alloc(position.guardLength);
    const { bytesRead } = await handle.read(
      window,
      0,
      position.guardLength,
      position.resumeOffset - position.guardLength,
    );
    return bytesRead === position.guardLength && fnv1a(window) === position.guardHash;
  } catch (error) {
    console.warn('usage transcript resume guard could not be read', error);
    return false;
  }
}

/**
 * Returning empty for a read failure lets the cache memoise it under the same size and mtime,
 * silently dropping that file's usage until it changes.
 */
export async function readTranscriptRecords(
  filePath: string,
  parser: LineTranscriptParser<unknown>,
  resumeFrom?: TranscriptParsePosition,
): Promise<TranscriptParseResult | null> {
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(filePath, 'r');
  } catch (error) {
    if (!missing(error)) console.warn(`usage transcript ${filePath} could not be opened`, error);
    return null;
  }

  try {
    let state = parser.initial_state();
    let resumed = false;
    let start = 0;
    const revived =
      resumeFrom !== undefined && resumeFrom.resumeOffset > 0
        ? parser.revive_state(resumeFrom.state)
        : undefined;
    if (revived !== undefined && (await guardMatches(handle, resumeFrom!))) {
      state = structuredClone(revived);
      start = resumeFrom!.resumeOffset;
      resumed = true;
    }

    const parseLine = (line: string, lineState: unknown, out: UsageRecord[]): void => {
      if (!parser.might_carry_usage(line)) return;
      for (const record of parser.parse_line(line, lineState)) out.push(record);
    };

    const toLineString = (lineBuffer: Buffer): string => {
      const content =
        lineBuffer.length > 0 && lineBuffer[lineBuffer.length - 1] === CARRIAGE_RETURN
          ? lineBuffer.subarray(0, -1)
          : lineBuffer;
      return content.toString('utf8');
    };

    const records: UsageRecord[] = [];
    // Split lines at Buffer level, not with `readline`, because resuming needs byte-exact offsets
    // that decoded strings cannot provide.
    let resumeOffset = start;
    let pendingChunks: Buffer[] = [];
    const stream = handle.createReadStream({
      start,
      autoClose: false,
      highWaterMark: TRANSCRIPT_CHUNK_BYTES,
    }) as AsyncIterable<Buffer>;
    for await (const chunk of stream) {
      if (!chunk.includes(NEWLINE)) {
        pendingChunks.push(chunk);
        continue;
      }
      const buffer: Buffer =
        pendingChunks.length === 0 ? chunk : Buffer.concat([...pendingChunks, chunk]);
      pendingChunks = [];
      let lineStart = 0;
      for (;;) {
        const newlineIndex = buffer.indexOf(NEWLINE, lineStart);
        if (newlineIndex === -1) break;
        parseLine(toLineString(buffer.subarray(lineStart, newlineIndex)), state, records);
        lineStart = newlineIndex + 1;
      }
      resumeOffset += lineStart;
      if (lineStart < buffer.length) pendingChunks.push(buffer.subarray(lineStart));
    }

    // A trailing unterminated line is parsed but not consumed, because counting it now and its
    // full form later double counts.
    const tailRecords: UsageRecord[] = [];
    if (pendingChunks.length > 0) {
      const pending = pendingChunks.length === 1 ? pendingChunks[0]! : Buffer.concat(pendingChunks);
      if (pending.length > 0) parseLine(toLineString(pending), structuredClone(state), tailRecords);
    }

    const guardLength = Math.min(GUARD_LENGTH, resumeOffset);
    let guardHash = 0;
    if (guardLength > 0) {
      const window = Buffer.alloc(guardLength);
      await handle.read(window, 0, guardLength, resumeOffset - guardLength);
      guardHash = fnv1a(window);
    }

    return {
      records,
      tailRecords,
      position: {
        resumeOffset,
        guardLength,
        guardHash,
        state,
      },
      resumed,
    };
  } catch (error) {
    console.warn(`usage transcript ${filePath} could not be read`, error);
    return null;
  } finally {
    await handle
      .close()
      .catch((error: unknown) =>
        console.warn(`usage transcript ${filePath} could not be closed`, error),
      );
  }
}
