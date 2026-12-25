import type { FoundClaim } from '../contracts.ts';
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
/** Someone gave the answer before, or the claim is gone with its page. */
const NOTHING_TO_JUDGE = /No take proposal #|is already '(accepted|rejected)'/;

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
  const found: TakeProposal[] = [];
  for (const { id } of await gbrain.sources()) {
    const list = ['takes', 'propose', '--json', '--limit', String(LIST_LIMIT)];
    found.push(
      ...(JSON.parse(await gbrain.must(list, { ...of_source(id), signal })) as TakeProposal[]),
    );
  }
  const titles = new Map<string, string>();
  for (const { page_slug: slug, source_id } of found) {
    if (titles.has(`${source_id} ${slug}`)) continue;
    // The server of GBrain puts a warning for agents around the title of some pages.
    const { code, out } = await gbrain.run(
      ['call', 'get_page', JSON.stringify({ slug, source_id })],
      { signal },
    );
    const title = code === 0 ? (JSON.parse(out) as { title?: string }).title : undefined;
    titles.set(`${source_id} ${slug}`, title || slug);
  }
  return found.map((claim) => ({
    id: claim.id,
    source_id: claim.source_id,
    page: titles.get(`${claim.source_id} ${claim.page_slug}`)!,
    text: claim.claim_text,
    holder: claim.holder,
    weight: claim.weight,
    found_at: Math.floor(Date.parse(claim.proposed_at) / 1000),
  }));
}

export async function judge_claim(
  gbrain: GBrain,
  { id, source_id }: FoundClaim,
  accepted: boolean,
): Promise<void> {
  const answer = accepted ? '--accept' : '--reject';
  const { code, out, err } = await gbrain.run(
    ['takes', 'propose', answer, String(id)],
    of_source(source_id),
  );
  if (code === 0 || NOTHING_TO_JUDGE.test(err)) return;
  // The first sentence. The rest names commands and files, and only the log needs it.
  const [, reason] = /^(?:Error(?: \[\w+\])?: )(.+?(?:\.(?=\s)|\n))/m.exec(`${err}\n`) ?? [];
  throw new Error((reason ?? err.split('\n')[0]!).trim() || 'GBrain gave no reason.', {
    cause: err || out,
  });
}
