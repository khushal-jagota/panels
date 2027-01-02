import type { Node } from 'prosemirror-model';
import { AttrStep, Mapping, Step, Transform } from 'prosemirror-transform';
import type { ReadSql } from '../core/database/contracts.ts';
import { write_markdown, type PageDocument, type PageThings } from '../shared/page_blocks/index.ts';
import { read_markdown } from '../shared/page_blocks/read_markdown.ts';
import {
  HOME_CLIENT,
  page_schema,
  rebase,
  try_step,
  type StepsToSend,
} from '../shared/page_steps/index.ts';
import type { Change, Stopped } from '../things/index.ts';
import type { PageMarkdown, PagePiece, PageWordsData } from './contracts.ts';
import { steps_to_new_text, type NewText } from './new_text.ts';
import { new_id, page_at, saves_after, steps_of, type PageAt } from './saves.ts';

/** What a change does to the page as it stands now. */
export interface ReadyChange {
  readonly is: 'ready';
  readonly before: PageAt;
  readonly client: string;
  readonly steps: readonly Step[];
  readonly doc: Node;
}

const refused = (why: string): Stopped<PageWordsData> => ({ is: 'refused', why });
const changed_since = ({ place }: PageAt): Stopped<PageWordsData> => ({
  is: 'changed_since',
  now: { place },
});

export function ready_change(
  sql: ReadSql,
  change: Change<PageWordsData>,
  things: () => PageThings,
): ReadyChange | Stopped<PageWordsData> {
  const page = change.about[0]?.id;
  if (!page) return refused('Words need a page that is there already.');
  if (change.way_back) return refused('The words of a page cannot go back yet.');
  const { saw, wants } = change;
  if (wants && 'sent' in wants) return from_window(sql, page_at(sql, page)!, wants.sent);
  if (!saw || !('place' in saw)) return refused('Say at which place of the page you looked.');
  if (!wants || 'place' in wants) return refused('Say what the page must hold.');
  const base = page_at(sql, page, saw.place);
  if (!base) return refused('This page never stood at that place.');
  return from_text(sql, base, wants, things());
}

function from_window(
  sql: ReadSql,
  before: PageAt,
  sent: StepsToSend,
): ReadyChange | Stopped<PageWordsData> {
  if (sent.client === HOME_CLIENT) return refused('A window cannot write as the home.');
  // The steps of the home itself only give ids to blocks, so they move no word.
  const later = saves_after(sql, before.page, sent.place)?.filter(
    ({ client }) => client !== HOME_CLIENT,
  );
  if (!later || later.some(({ client }) => client !== sent.client)) return changed_since(before);
  if (later.flatMap(({ steps }) => steps).length !== sent.after_mine) return changed_since(before);
  const tr = new Transform(before.doc);
  try {
    for (const json of sent.steps) tr.step(Step.fromJSON(page_schema, json));
    tr.doc.check();
  } catch (error) {
    return refused(`These steps do not fit the page: ${(error as Error).message}`);
  }
  return { is: 'ready', before, client: sent.client, steps: tr.steps, doc: tr.doc };
}

function from_text(
  sql: ReadSql,
  base: PageAt,
  wants: PageMarkdown | PagePiece,
  things: PageThings,
): ReadyChange | Stopped<PageWordsData> {
  let markdown: string;
  if ('markdown' in wants) markdown = wants.markdown;
  else {
    const text = write_markdown(base.doc.toJSON() as PageDocument, things);
    const pieces = text.split(wants.replace);
    if (wants.replace === '' || pieces.length !== 2)
      return refused(
        pieces.length > 2 && wants.replace !== ''
          ? 'These words stand more than once in the page. Give more of the text around them.'
          : 'These words do not stand in the page.',
      );
    markdown = pieces.join(wants.with);
  }
  const text = steps_to_new_text(base.doc, read_markdown(markdown, things), things);
  const before = page_at(sql, base.page)!;
  const later = steps_of(saves_after(sql, base.page, base.place)!);
  const tr = later.length === 0 ? text.tr : over_later_steps(text, later);
  if (!tr) return changed_since(before);
  tr.doc.check();
  return { is: 'ready', before, client: 'text', steps: tr.steps, doc: tr.doc };
}

const same_line = (old: Node, now: Node | null): boolean =>
  now !== null &&
  old.content.eq(now.content) &&
  old.hasMarkup(now.type, 'id' in now.attrs ? { ...now.attrs, id: old.attrs.id } : now.attrs);

/** Null if somebody changed one of the same lines since. Then nothing of the change goes in. */
function over_later_steps({ tr, touched }: NewText, later: readonly Step[]): Transform | null {
  const since = new Mapping(later.map((step) => step.getMap()));
  const base = tr.docs[0] ?? tr.doc;
  const now = later.reduce((doc, step) => step.apply(doc).doc!, base);
  for (const { pos, node } of touched)
    if (!same_line(node, now.nodeAt(since.map(pos, 1)))) return null;
  const both = new Transform(tr.doc);
  const unsent = tr.steps.map((step, index) => ({
    step,
    inverted: step.invert(tr.docs[index]!),
    act: '',
  }));
  const rebased = rebase(
    both,
    unsent,
    later.map((step) => ({ step, is_mine: false })),
  );
  if (rebased.unsent.length < unsent.length || rebased.lost.length > 0) return null;
  const result = new Transform(now);
  return rebased.unsent.every(({ step }) => try_step(result, step)) ? result : null;
}

/** Each block needs an id of its own, so that a link can name it. */
export function steps_for_ids(doc: Node): { steps: Step[]; doc: Node } {
  const tr = new Transform(doc);
  const seen = new Set<unknown>();
  doc.descendants((node, pos) => {
    const { id } = node.attrs as { id?: string | null };
    if (id === null || seen.has(id)) tr.step(new AttrStep(pos, 'id', new_id()));
    else if (id !== undefined) seen.add(id);
    return !node.isTextblock;
  });
  return { steps: tr.steps, doc: tr.doc };
}
