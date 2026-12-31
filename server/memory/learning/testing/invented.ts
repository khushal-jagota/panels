import { createHash } from 'node:crypto';
export function invented(
  size = 2,
  worker?: { id: string; end: number },
  lesson = false,
  topic = false,
) {
  const data: Record<string, string> = {};
  const talks = [],
    links = [];
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  for (let n = 0; n < size; n++) {
    const subject_id = worker?.id ?? 't_' + n,
      note = 'sources/notes/2026-11-01-' + subject_id.replaceAll('_', '-'),
      slug =
        (topic
          ? n === 0
            ? 'wiki/concepts/fruit-'
            : 'sources/fruit-'
          : lesson
            ? 'lessons/coding/what-changes/fruit-'
            : 'taste/fruit-') + n;
    const text = 'Pick orchard ' + n + '.';
    data['pages/' + note + '.md'] =
      '---\ntype: source\nfacts_backstop: "off"\ntitle: Orchard visit ' +
      n +
      '\n---\n\n' +
      text +
      '\nfacts_backstop: "off"\n';
    data['pages/' + slug + '.md'] =
      '---\ntype: ' +
      (lesson ? 'lesson' : 'taste') +
      '\ntitle: Apples ' +
      n +
      '\n---\n\nFresh apples.\n\n<!-- timeline -->\n\n- **2026-11-01** | [[' +
      note +
      ']] — “' +
      text +
      '” [Source: User]\n';
    if (topic)
      data['pages/' + slug + '.md'] =
        '---\ntype: ' +
        (n === 0 ? 'concept' : 'source') +
        '\ntitle: Orchards\n---\n\nFresh apples. [[' +
        note +
        ']]\n';
    data['learning/' + n + '.json'] = JSON.stringify({
      kind: 'ticket',
      subject_id,
      moment: String(worker?.end ?? 1793570000),
      note,
      own_words: [{ text, at: (worker?.end ?? 1793570000) - 200, answers: '', answered: null }],
      not_used: [],
    });
    talks.push(
      JSON.stringify({
        note,
        source: 'conversation-1',
        data: { lines: [{ by: 'user', text, at: (worker?.end ?? 1793570000) - 200 }] },
      }),
    );
    links.push(JSON.stringify({ from_page: slug, to_page: note }));
  }
  data['talks.jsonl'] = talks.join('\n');
  data['links.jsonl'] = links.join('\n');
  const files = Object.entries(data).map(([path, value]) => ({
    path,
    bytes: Buffer.byteLength(value),
    sha256: sha(value),
  }));
  const counts = {
    pages: size,
    notes: size,
    learning: size,
    links: size,
    talks: size,
    files: files.length,
  };
  data['manifest.json'] = JSON.stringify({ counts, files });
  return {
    files: Object.fromEntries(
      Object.entries(data).map(([path, value]) => [path, Buffer.from(value).toString('base64')]),
    ),
    digest: sha(data['manifest.json']),
    report: '/files/chief/orchard.md',
  };
}
/** The same set with another text in one file, and a manifest that fits it. */
export function with_file(set: ReturnType<typeof invented>, path: string, text: string) {
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  const encode = (value: string) => Buffer.from(value).toString('base64');
  const manifest = JSON.parse(Buffer.from(set.files['manifest.json']!, 'base64').toString());
  const file = manifest.files.find((one: { path: string }) => one.path === path);
  Object.assign(file, { bytes: Buffer.byteLength(text), sha256: sha(text) });
  const changed = JSON.stringify(manifest);
  return {
    ...set,
    files: { ...set.files, [path]: encode(text), 'manifest.json': encode(changed) },
    digest: sha(changed),
  };
}
