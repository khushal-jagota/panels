import { Step } from 'prosemirror-transform';
import { expect, test } from 'vitest';
import { page_schema } from './index.ts';
import { words_in, write_at_random, type RandomHome } from './testing/random_writing.ts';
import type { SentSteps } from './window_line.ts';

function home_in_memory(): RandomHome {
  let page = page_schema.node(
    'doc',
    null,
    [0, 1, 2, 3, 4].map((line) =>
      page_schema.node('paragraph', { id: `p${line}` }, [
        page_schema.text([0, 1, 2, 3, 4, 5].map((word) => `b${line}${word}.`).join(' ')),
      ]),
    ),
  );
  const saves: (SentSteps & { at: number })[] = [];
  let at = 0;
  return {
    save: (_author, sent) => {
      if (sent.at !== at) return false;
      for (const json of sent.steps) {
        const { doc, failed } = Step.fromJSON(page_schema, json).apply(page);
        if (!doc) throw new Error(failed!);
        page = doc;
      }
      page.check();
      saves.push({ at, client: sent.client, steps: JSON.parse(JSON.stringify(sent.steps)) });
      at += sent.steps.length;
      return true;
    },
    since: (from) => saves.filter((save) => save.at >= from),
    page: () => page,
  };
}

test('random writing of four windows loses no word and writes none twice', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const home = home_in_memory();
    const sync = [0.5, 0.2, 0.05, 0][seed % 4]!;
    const { written, taken_out, windows } = write_at_random(home, { seed, edits: 40, sync });
    const page = home.page();
    for (const window of windows) expect(window.toJSON(), `seed ${seed}`).toEqual(page.toJSON());
    const words = words_in(page);
    const lost = [...written].filter((word) => !taken_out.has(word) && !words.includes(word));
    const twice = words.filter((word, index) => words.indexOf(word) !== index);
    expect({ seed, lost, twice }).toEqual({ seed, lost: [], twice: [] });
  }
});
