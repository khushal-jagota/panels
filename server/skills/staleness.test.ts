/** Risk: the skill check reads its own copy of the command tree and drifts from the CLI. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { skill_text } from './agent_text.ts';
import { PACKAGED_SKILLS_ROOT, packaged_skill_names } from './data.ts';
import { expect, test } from 'vitest';
import type { ReadSql } from '../core/database/contracts.ts';
import { stale_references } from './staleness.ts';

test('the skill check reads the declared command tree, hidden commands included', () => {
  const source =
    'Run `panels ticket request-recap <ticket-id>`, `staff ticket show brief`, `staff unknown-command`, ' +
    '`panels api GET /api/tickets`, and `panels worker my-ticket`.\n**Brief → Done**';
  const sql = {
    all: (query: string) =>
      query.includes('managed_skills') ? [{ skill_name: 'probe', source_text: source }] : [],
  } as unknown as ReadSql;
  expect(stale_references(sql).filter((reference) => reference.skill_name === 'probe')).toEqual([
    { skill_name: 'probe', kind: 'command', reference: 'panels worker my-ticket' },
    { skill_name: 'probe', kind: 'command', reference: 'staff unknown-command' },
  ]);

  // A new command example without its old line would reach an older machine unchanged.
  for (const name of packaged_skill_names()) {
    const source = readFileSync(join(PACKAGED_SKILLS_ROOT, name, 'SKILL.md'), 'utf8');
    const previous = skill_text(name, source, false);
    expect(previous, name).not.toMatch(/(?<![\w-])staff\b/);
    expect(skill_text(name, previous, true), name).toBe(source);
  }
});
