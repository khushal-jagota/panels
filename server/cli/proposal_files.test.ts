import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import type { Invocation } from './contracts.ts';
import { find_artifact } from './proposal_files.ts';

test('a proposal takes files only from its artifacts folder', () => {
  const ticket = mkdtempSync(join(tmpdir(), 'proposal-files-'));
  onTestFinished(() => rmSync(ticket, { recursive: true, force: true }));
  const artifacts = join(ticket, 'artifacts');
  mkdirSync(join(artifacts, 'pictures'), { recursive: true });
  writeFileSync(join(ticket, 'note.txt'), 'beside the folder');
  writeFileSync(join(artifacts, 'plan.txt'), 'in the folder');
  symlinkSync(join(ticket, 'note.txt'), join(artifacts, 'outside.txt'));
  symlinkSync('../plan.txt', join(artifacts, 'pictures', 'inside.txt'));
  const find = (path: string) =>
    find_artifact(
      { environment: { PLAN_TICKET_ARTIFACTS_DIR: artifacts } } as unknown as Invocation,
      't_1',
      path,
    );

  expect(find('artifacts/plan.txt')).toBe(join(artifacts, 'plan.txt'));
  expect(find('artifacts/pictures/inside.txt')).toBe(join(artifacts, 'pictures', 'inside.txt'));
  expect(find('artifacts/../note.txt')).toBeNull();
  expect(find('artifacts/outside.txt')).toBeNull();
});
