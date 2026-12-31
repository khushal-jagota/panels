import type { FoundClaim } from '../contracts.ts';
import { MemoryCommandFailed } from '../command.ts';
import type { GBrain } from './gbrain.ts';

/** Only pages from outside. A claim about a note of our own work is no news to the User. */
export const CLAIM_PAGE_TYPES = [
  'email',
  'slack',
  'imessage',
  'conversation',
  'meeting',
  'person',
  'company',
] as const;
const LIST_LIMIT = 500;
/** All pages of a source in one call. Without a limit GBrain gives 50. */
const PAGES_LIMIT = 1_000_000;
/** It needs up to 4 seconds. */
const ANSWER_LIMIT_SECONDS = 10;
/** Someone gave the answer before, or the claim is gone with its page. */
const NOTHING_TO_JUDGE = /No take proposal #|is already '(accepted|rejected)'/;
const PAGE_IS_GONE = /Error \[page_not_found\]|canonical file was removed/;

interface TakeProposal {
  readonly id: number;
  readonly source_id: string;
  readonly page_slug: string;
  readonly claim_text: string;
  readonly holder: string;
  readonly weight: number;
  readonly proposed_at: string;
}
/** GBrain lists and judges the claims of one source at a time. */
const of_source = (GBRAIN_SOURCE: string) => ({ extra: { GBRAIN_SOURCE } });

export async function read_claims(
  gbrain: GBrain,
  signal: AbortSignal,
): Promise<readonly FoundClaim[]> {
  const waiting: FoundClaim[] = [];
  for (const { id: source_id, archived } of await gbrain.sources()) {
    if (archived) continue;
    const list = ['takes', 'propose', '--json', '--limit', String(LIST_LIMIT)];
    const found = JSON.parse(
      await gbrain.must(list, { ...of_source(source_id), signal }),
    ) as TakeProposal[];
    if (found.length === 0) continue;
    // Not from the server of GBrain, which puts a warning for agents around some titles.
    const asked = JSON.stringify({ source_id, limit: PAGES_LIMIT });
    const pages = JSON.parse(await gbrain.must(['call', 'list_pages', asked], { signal })) as {
      slug: string;
      title: string;
    }[];
    const titles = new Map(pages.map(({ slug, title }) => [slug, title]));
    for (const claim of found)
      waiting.push({
        id: claim.id,
        source_id,
        page: titles.get(claim.page_slug) || claim.page_slug,
        text: claim.claim_text,
        holder: claim.holder,
        weight: claim.weight,
        found_at: Math.floor(Date.parse(claim.proposed_at) / 1000),
      });
  }
  return waiting;
}

/** False when the page is gone, so that nobody can accept the claim any more. */
export async function judge_claim(
  gbrain: GBrain,
  { id, source_id }: FoundClaim,
  accepted: boolean,
): Promise<boolean> {
  const args = ['takes', 'propose', accepted ? '--accept' : '--reject', String(id)];
  // GBrain loses a claim whose accept is cut off, so a stop does not end it.
  const result = await gbrain.run(args, {
    ...of_source(source_id),
    signal: undefined,
    limit_seconds: ANSWER_LIMIT_SECONDS,
  });
  if (PAGE_IS_GONE.test(result.err)) return false;
  if (result.code !== 0 && !NOTHING_TO_JUDGE.test(result.err))
    throw new MemoryCommandFailed('gbrain takes', result);
  return true;
}
