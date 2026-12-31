import { expect, test } from 'vitest';
import type { Line, Work } from './contracts.ts';
import { extract } from './extract.ts';
import { Media } from './media.ts';

// Risk: long work is read in parts. One remark about a picture then comes back from each part, a remark
// about another subject gets the picture, or a review in a later part loses it.
test('a picture goes only with the part that shows or reviews it', async () => {
  const said = (at: number, text: string) => ({ at, by: 'user', text }) as const;
  const long_work = (at: number): Line[] =>
    Array.from({ length: 12 }, () => ({ at, by: 'worker', text: 'Planted. '.repeat(200) }));
  const lines: Line[] = [
    said(100, 'This page is a goldmine.'),
    ...long_work(200),
    said(300, 'Right, make the gate green.'),
    ...long_work(400),
    { at: 500, by: 'worker', text: 'Here is the new shed.' },
    ...long_work(600),
    said(700, 'I like this one.'),
    ...long_work(800),
    said(900, 'Right.'),
  ];
  const own = lines.filter(({ by }) => by === 'user');
  const work: Work = {
    ...{ subject: 'ticket', id: 't_beds', title: 'Garden', date: '2026-12-01', worker_type: null },
    ...{ brief: null, stages: [], proposals: [], facts: [], troubles: [], lines },
    said: own.map(({ at, text }) => ({
      ...{ at, text, about: '', stage: null, model: null, answers: null, next: null },
    })),
  };
  const media = new Media();
  media.add('page.png', 'page', 'From the User in message c/1 at 100', own[0]!.text);
  media.add('shed.png', 'shed', 'To the User in message c/9 at 500', 'Here is the new shed.');
  const names = new Map(media.list().map(({ id, name }) => [id, name]));
  let questions = 0;
  // This reader ties each file that it gets to each remark, and takes the words beside a file as one.
  const { points } = await extract(
    work,
    own.map(({ text }) => [{ text, by: 'person' }]),
    'Europe/London',
    async (_, text) => {
      questions++;
      const files = [...text.matchAll(/^\{"id".*$/gm)].map(([file]) => JSON.parse(file));
      const heard = [...text.matchAll(/^### The User\n(.+)$/gm)].map(([, words]) => words!);
      const beside = files.map(({ words }) => words).filter((words) => !heard.includes(words));
      const ids = files.map(({ id }) => id);
      const things = [...heard, ...beside].map((words) => ({
        ...{ words: [words], files: ids, reason: 'Seen' },
      }));
      if (ids.length) things.push({ words: [], files: ids, reason: 'Reviewed' });
      return JSON.stringify({ unsaved: [], things });
    },
    media.list(),
  );
  expect(questions).toBeGreaterThan(4);
  const shown = points.map((one) => [
    /^Their words: "(.*)"$/m.exec(one)?.[1],
    /^Context files: (.*)$/m
      .exec(one)?.[1]
      ?.split(',')
      .map((id) => names.get(id)),
  ]);
  expect(shown).toEqual([
    ['This page is a goldmine.', ['page.png']],
    ['Right, make the gate green.', undefined],
    ['I like this one.', ['shed.png']],
    ['Right.', undefined],
  ]);
  // Risk: a short answer gets the source of another message with the same word.
  const sources = points.map((one) => /^Where: message (\d+)/m.exec(one)?.[1]);
  expect(sources).toEqual(['1', '2', '3', '4']);
});
