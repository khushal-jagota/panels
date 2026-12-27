import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryFolder } from '../folder.ts';

/**
 * Our own page types, as docs/architecture/schema-packs.md in GBrain says. A note keeps GBrain's
 * type `source`, because GBrain takes facts only from its own types.
 */
const PACK_NAME = 'regular-staff';
const PACK = `api_version: gbrain-schema-pack-v1
name: ${PACK_NAME}
version: 0.0.1
gbrain_min_version: 0.60.0
extends: gbrain-base-v2
description: Pages that Regular Staff adds
phases: []
page_types:
  - {name: lesson, primitive: concept, path_prefixes: [lessons/], aliases: [], extractable: false, expert_routing: false}
  - {name: taste, primitive: concept, path_prefixes: [taste/], aliases: [], extractable: false, expert_routing: false}
  - {name: way-of-working, primitive: concept, path_prefixes: [how-we-work/], aliases: [], extractable: false, expert_routing: false}
  - {name: project-lesson, primitive: concept, path_prefixes: [in-projects/], aliases: [], extractable: false, expert_routing: false}
  - {name: stage, primitive: concept, path_prefixes: [guidance/], aliases: [], extractable: false, expert_routing: false}
  - {name: worker-type, primitive: concept, path_prefixes: [worker-types/], aliases: [], extractable: false, expert_routing: false}
link_types: []
takes_kinds: [fact, take, bet, hunch]
borrow_from: []
frontmatter_links: []
enrichable_types: []
filing_rules: []
`;

/**
 * Where GBrain lets an agent save: the folders of its own page types and filing rules, without the
 * ones above and without the notes in `sources/`. The guidance comes from those, so only the memory
 * itself writes there. The first folder gets a text that names no place.
 */
export const AGENT_FOLDERS = [
  'inbox/',
  'memory/',
  'agents/',
  ...['people/', 'companies/', 'orgs/', 'accounts/', 'deals/', 'projects/', 'products/'],
  ...['concepts/', 'ideas/', 'originals/', 'questions/', 'analysis/', 'actions/', 'notes/'],
  ...['meetings/', 'conversations/', 'daily/', 'personal/', 'life/', 'places/', 'trips/'],
  ...['media/', 'articles/', 'books/', 'videos/', 'podcasts/', 'writing/', 'civic/', 'wiki/'],
];

/** A restored home has none of these settings, so each start writes them again. */
export function write_page_types_and_file_store(folder: MemoryFolder): void {
  const settings = join(folder.brain, '.gbrain');
  const pack = join(settings, 'schema-packs', PACK_NAME);
  mkdirSync(pack, { recursive: true, mode: 0o700 });
  writeFileSync(join(pack, 'pack.yaml'), PACK);
  const path = join(settings, 'config.json');
  const config = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    path,
    JSON.stringify(
      {
        ...config,
        schema_pack: PACK_NAME,
        secrets: { ...(config.secrets as object), on_write: 'redact' },
        storage: { backend: 'local', bucket: 'files', localPath: folder.files },
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  );
}
