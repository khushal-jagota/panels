import type { MemoryStep, MemoryActivity } from '../../../shared/conversationView.ts';
import { memory_words as words } from '../../../memory/display.ts';

type Fields = Record<string, unknown>;
function object(text: string): Fields {
  try {
    const o = JSON.parse(text);
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}
function page(slug: string, title: string, label = 'Gave it'): MemoryStep {
  const name = words(title) || words(slug.split('/').at(-1)?.replaceAll('-', ' ')) || 'A page';
  return { label, slug, preview: name, lines: [] };
}
const count = (n: number, single: string, multiple: string) =>
  n + ' ' + (n === 1 ? single : multiple);

export function supplied(text: string): MemoryStep[] {
  const data = text.split('[From the memory]')[1]?.split('[/From the memory]')[0] ?? '';
  const steps: MemoryStep[] = [];
  const sentences: string[] = [];
  let section = '';
  for (const line of data
    .replace(/\n?\x60{3}text\n([\s\S]*?)\n\x60{3}/g, (_, s: string) => s.replaceAll('\n', ' '))
    .split('\n')) {
    if (line.startsWith('## ')) {
      section = line;
      continue;
    }
    const card =
      /^- \*\*(.*?)\*\* → `([^`]+)`/.exec(line) ?? /^- (.+?) \(([^ )]+)\)(?::|$)/.exec(line);
    if (card && (!section || section === '## Standing entities'))
      steps.push(page(card[2], card[1]));
    else if (/^[-*] /.test(line) && /facts|threads|memory|remember/i.test(section)) {
      const sentence = words(
        line
          .slice(2)
          .replace(/\s*\[[^\]]*\/[^\]]*\]\s*(?=\([0-9.]+\)$)/, '')
          .replace(/^(?:\[[^\]]*\]\s*)+/, '')
          .replace(/\s*\([^()]*\d\.\d+\)$/, ''),
      );
      if (sentence) sentences.push(sentence);
    }
  }
  if (sentences.length)
    steps.push({
      label: 'Gave it',
      preview: count(sentences.length, 'thing it remembered', 'things it remembered'),
      lines: sentences,
    });
  return steps;
}

const actions: Record<string, string> = {
  search: 'Looked for',
  query: 'Looked for',
  search_exact: 'Looked for',
  find_pages: 'Looked for',
  recall: 'Looked for',
  memory_recall: 'Looked for',
  entity: 'Looked for',
  list_pages: 'Looked for',
  get_page: 'Read',
  remember: 'Saved',
  put_page: 'Saved',
  append_page: 'Saved',
  add_timeline_entry: 'Saved',
  memory_write: 'Saved',
  capture: 'Saved',
  edit_page: 'Corrected',
  correct: 'Corrected',
  forget: 'Removed',
  forget_fact: 'Removed',
  delete_page: 'Removed',
};
export function commands(command: string) {
  const calls: { name: string; input: Fields; cut: boolean }[] = [];
  const shell = command.replace(/^\S*\b(?:ba|z)?sh -l?c ['"]/, '').replaceAll("'\\''", "'");
  for (const match of shell.matchAll(
    /(?:^|[;&|\n(])\s*(?:(?:echo|printf)(?:\s+-n)?\s+([^\n]*?)\s*\|\s*)?(?:staff|panels)\s+memory\s+use\s+(\w+)\b([^;\n&]*)/g,
  )) {
    const [, raw = '', name, tail] = match;
    const json = raw.match(/\{.*\}/)?.[0] ?? '';
    const fields = object(json);
    calls.push({
      name,
      input: Object.keys(fields).length
        ? fields
        : object(json.replaceAll('\\"', '"').replaceAll("'\"'\"'", "'")),
      cut: tail.includes('|'),
    });
  }
  const direct = /^(?:mcp__)?gbrain(?:__|\/)(\w+)$/.exec(command);
  if (direct) calls.push({ name: direct[1], input: {}, cut: false });
  return calls;
}

// A cut result can still contain complete titles before the cut.
function titles_in_prefix(raw: string) {
  return Array.from(raw.matchAll(/"title"\s*:\s*("(?:[^"\\]|\\.)*")/g), (m) =>
    words(object('{"t":' + m[1] + '}').t),
  ).filter(Boolean);
}

export function activity_steps(
  calls: ReturnType<typeof commands>,
  output: string,
  status: string,
): MemoryStep[] {
  const results = output
    .trim()
    .split('\n')
    .filter((line) => /^[\[{]/.test(line));
  const aligned = results.length === calls.length;
  const steps: MemoryStep[] = [];
  calls.forEach(({ name, input, cut }, index) => {
    const label =
      name === 'remember' && input.replaces != null
        ? 'Corrected'
        : Object.hasOwn(actions, name)
          ? actions[name]
          : null;
    if (!label) return;
    // The CLI can append prose notices. A pipeline or an incomplete array cannot prove a total.
    const result = aligned ? results[index] : calls.length === 1 ? output : '';
    const envelope = object(result);
    const raw =
      typeof envelope.text === 'string' && 'is_error' in envelope ? envelope.text : result;
    const parsed = object(raw);
    const failed =
      envelope.is_error === true ||
      parsed.status === 'failed' ||
      !!parsed.error ||
      parsed.is_error === true ||
      (status === 'failed' && (calls.length === 1 || index === calls.length - 1));
    const running = status === 'running' && !failed;
    const slug =
      typeof input.slug === 'string'
        ? input.slug
        : typeof parsed.slug === 'string'
          ? parsed.slug
          : '';
    const query = words(
      input.query ??
        input.text ??
        input.question ??
        input.name ??
        (Array.isArray(input.names) ? input.names.join(', ') : ''),
    );
    const items = Array.isArray(input.items)
      ? input.items
          .map((item) => words(item?.fact))
          .filter(Boolean)
          .join(' ')
      : '';
    const edits = Array.isArray(input.edits)
      ? input.edits
          .map((e) => words(e?.new_text))
          .filter(Boolean)
          .join(' ')
      : '';
    const sentence = words(
      input.fact ??
        input.sentence ??
        input.content ??
        input.new_text ??
        input.replacement ??
        input.note ??
        input.event ??
        input.memory ??
        input.value ??
        input.title ??
        input.reason ??
        (items || edits || query),
    );
    const search = label === 'Looked for';
    const preview = search ? query : sentence;
    const title = words(parsed.title) || (label === 'Read' ? titles_in_prefix(raw)[0] : '') || '';
    const step: MemoryStep =
      label === 'Read' && slug
        ? page(slug, title, label)
        : {
            label,
            preview: preview || title || 'Details unavailable',
            lines: preview ? [preview] : [],
          };
    if (failed) {
      step.failed = true;
      step.ended = 'Failed';
      delete step.slug;
    } else if (running) {
      step.running = true;
      if (search) step.label = 'Looking for';
    } else if (search) {
      const hits = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.results)
          ? parsed.results
          : null;
      if (
        hits &&
        !cut &&
        hits.every((hit) => hit && typeof hit === 'object' && ('title' in hit || 'slug' in hit))
      )
        step.ended = hits.length ? hits.length + ' found' : 'Found nothing';
      const titles = hits?.map((hit) => words(hit?.title)) ?? titles_in_prefix(raw);
      if (!step.lines.length) step.lines.push(step.preview);
      step.lines.push(...titles.filter(Boolean));
    }
    steps.push(step);
  });
  return steps;
}

export function summarize(steps: MemoryStep[]): MemoryActivity {
  const used = steps.filter((s) => s.label !== 'Gave it');
  const running = used.some((s) => s.running);
  const parts: string[] = [];
  for (const [label, one, many] of [
    ['Looked for', 'search', 'searches'],
    ['Read', 'page read', 'pages read'],
    ['Saved', 'thing saved', 'things saved'],
    ['Corrected', 'thing corrected', 'things corrected'],
    ['Removed', 'thing removed', 'things removed'],
  ]) {
    const n = used.filter(
      (s) =>
        !s.failed && (s.label === label || (label === 'Looked for' && s.label === 'Looking for')),
    ).length;
    if (n) parts.push(count(n, one, many));
  }
  const failures = used.filter((s) => s.failed).length;
  if (failures) parts.push(failures + ' failed');
  return {
    steps,
    running,
    label: running
      ? 'The agent is using the memory'
      : used.length
        ? 'The agent used the memory'
        : steps.length
          ? 'The memory helped the agent'
          : 'The memory added how to work with you',
    preview: used.length
      ? parts.join(', ')
      : steps.length
        ? 'with ' + new Intl.ListFormat('en').format(steps.map((s) => s.preview))
        : '',
  };
}
