import { readFileSync } from 'node:fs';
import { is_record } from '../../../core/records.ts';

type Json = Record<string, unknown>;
export type ReleaseTarget = 'linux_home' | 'darwin_home' | 'darwin_executor' | 'linux_executor';
interface Entry {
  number: number;
  published_at: string;
  release?: Json;
  publication?: Json;
}
interface ReleaseCase {
  name: string;
  revision?: string;
  padding?: number;
  padding_after?: number;
  releases: Entry[];
  answers: Record<ReleaseTarget, number | 'none' | 'refused'>;
}
const fixture = JSON.parse(
  readFileSync(new URL('./published_releases.json', import.meta.url), 'utf8'),
) as {
  asset_redirects: { url: string; result: string }[];
  release: Json;
  publication: Json;
  cases: ReleaseCase[];
};

export const asset_redirects = fixture.asset_redirects;

function changed(base: unknown, change: unknown): unknown {
  if (!is_record(base) || !is_record(change)) return change;
  const entries = Object.entries(change).map(([key, value]) => [key, changed(base[key], value)]);
  return { ...base, ...Object.fromEntries(entries) };
}
/** One fictional release with its publication, as the shared file describes them. */
export function fictional_release(entry: Entry): { release: Json; publication: Json } {
  const filled = JSON.stringify([fixture.release, fixture.publication])
    .replaceAll('@sha', String(entry.number).repeat(40))
    .replaceAll('@run', `${entry.number}9`)
    .replace(/"@n(\d)"/g, `${entry.number}$1`)
    .replace(/@n(\d)/g, `${entry.number}$1`);
  const [release, publication] = JSON.parse(filled) as [Json, Json];
  return {
    release: changed({ ...release, published_at: entry.published_at }, entry.release ?? {}) as Json,
    publication: changed(publication, entry.publication ?? {}) as Json,
  };
}
export const release_cases = fixture.cases.map((item) => {
  const built = item.releases.map(fictional_release);
  const list = [
    ...Array.from({ length: item.padding ?? 0 }, () => ({ tag_name: 'desktop-v1.0.0' })),
    ...built.map(({ release }) => release),
    ...Array.from({ length: item.padding_after ?? 0 }, () => ({ tag_name: 'desktop-v1.0.0' })),
  ];
  return {
    ...item,
    /** Null: GitHub refuses the page with status 422. */
    read_page: (page: number) => (page > 10 ? null : list.slice((page - 1) * 100, page * 100)),
    read_proof: (id: number) =>
      built[item.releases.findIndex(({ number }) => number * 10 === id)]?.publication,
  };
});
