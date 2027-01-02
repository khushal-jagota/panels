import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openedStory, takeStory } from './rotation.ts';

test('devices share ignored stories, a seven-day gap and the next offer turn', () => {
  const home = mkdtempSync(join(tmpdir(), 'story-'));
  const path = join(home, 'history.json');
  const week = 7 * 86400;
  try {
    openedStory(path, 'read-ahead');
    const eligible = ['read-ahead', 'first', 'second', 'third'];
    expect(takeStory(path, eligible, true, 0)).toBe('first');
    expect(takeStory(path, eligible, true, 0)).toBeNull();
    expect(takeStory(path, eligible, false, week - 1)).toBeNull();
    expect(takeStory(path, eligible, true, week)).toBe('second');
    expect(takeStory(path, eligible, true, 2 * week)).toBeNull();
    expect(takeStory(path, eligible, true, 2 * week)).toBe('third');
    expect(takeStory(path, eligible, false, 3 * week)).toBeNull();
    expect(takeStory(path, ['newly-relevant', ...eligible], false, 3 * week)).toBe(
      'newly-relevant',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
