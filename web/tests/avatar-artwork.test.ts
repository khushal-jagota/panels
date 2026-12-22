// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from 'node:fs';
// @ts-expect-error -- as above.
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AVATAR_CHARACTERS } from '../../server/managers/logic/avatar';

// A renamed or damaged felt file shows a blank avatar only for Managers with that character, so
// check every one.
describe('Felt 2 artwork', () => {
  it('has four complete planes for every character and the moon', () => {
    for (const name of [...AVATAR_CHARACTERS, 'moon']) {
      const file = readFileSync(new URL(`../src/lib/avatars/felt/${name}.felt`, import.meta.url));
      expect(inflateSync(file).length, name).toBe(4 * 344 * 344);
    }
  });
});
