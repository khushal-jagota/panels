import { is_record } from '../../core/records.ts';
import type { MemoryCommandAnswer } from '../contracts.ts';

/** Keep the understanding when the same search also returns the published text.
 * A direct get_page still reads either page. Never collapse different sources. */
export function stage_results<T extends { slug: string; source_id?: string }>(hits: readonly T[]) {
  const identity = (hit: T) => JSON.stringify([hit.source_id, hit.slug]);
  const stages = new Set(
    hits.filter((h) => /^guidance\/[^/]+\/[^/]+\/evidence$/.test(h.slug)).map(identity),
  );
  if (!stages.size) return hits;
  return hits.filter((h) => !stages.has(identity({ ...h, slug: h.slug + '/evidence' })));
}

export function search_answer(answer: MemoryCommandAnswer): MemoryCommandAnswer {
  if (answer.is_error || !answer.text.includes('/evidence')) return answer;
  let value: unknown;
  try {
    value = JSON.parse(answer.text);
  } catch {
    return answer;
  }
  const hits = is_record(value) ? value.results : value;
  if (!Array.isArray(hits) || !hits.every((hit) => is_record(hit) && typeof hit.slug === 'string'))
    return answer;
  const kept = stage_results(hits);
  if (kept.length === hits.length) return answer;
  return { ...answer, text: JSON.stringify(is_record(value) ? { ...value, results: kept } : kept) };
}
