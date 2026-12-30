/**
 * GBrain keeps a deleted page for some days and refuses a new one in its place. A page that the check
 * took back must not hold its address that long, so it is emptied before it goes. Its type tells it
 * apart from a page that a person took away: that one never comes back by this way.
 */
import { randomUUID } from 'node:crypto';
import { is_record } from '../../core/records.ts';
import type { MemoryCommandAnswer } from '../contracts.ts';

export const TAKEN_BACK = `---
type: taken-back
title: Taken back
---

The check took this page back, so it is empty.
`;
export const IS_TAKEN_BACK = /^---\n(?:(?!---).*\n)*?type: ["']?taken-back["']?\n/m;

type Use = (name: string, input: unknown) => Promise<MemoryCommandAnswer>;
/** The commands for an agent. A new page goes in where the check took one back. */
export function with_free_addresses(use: Use): Use {
  const read = async (slug: string, include_deleted: boolean) => {
    const { is_error, text } = await use('get_page', {
      ...{ slug, source_id: 'default', include_content: true },
      ...(include_deleted ? { include_deleted } : {}),
    });
    if (is_error && !text.includes('page_not_found')) throw new Error(text);
    return is_error ? null : (JSON.parse(text) as { content: string; revision: string });
  };
  return async (name, input) => {
    const answer = await use(name, input);
    if (!answer.is_error || name !== 'put_page' || !is_record(input)) return answer;
    const slug = String(input.slug);
    const empty = await read(slug, true);
    if (!empty || !IS_TAKEN_BACK.test(empty.content)) return answer;
    if ((await read(slug, false)) === null)
      await use('restore_page', {
        ...{ slug, expected_revision: empty.revision, request_id: randomUUID() },
      });
    const present = await read(slug, false);
    if (present === null) return answer;
    return use(name, {
      ...{ ...input, expected_revision: present.revision, request_id: randomUUID() },
    });
  };
}
