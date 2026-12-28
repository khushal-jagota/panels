import { expect, test } from 'vitest';
import {
  ai_forgot,
  character_of,
  i_dont_care,
  in_one_breath,
  own_phrase,
  project_that_waited,
  said_no,
  said_no_by_first_words,
  taking_so_long,
  times_of_no,
  who_is_right,
  who_you_are,
  word_that_went_away,
  words_for_one,
  type Line,
} from './picks.ts';
import { STRANGERS } from './strangers.ts';
import { is_usual } from './wording.ts';

const yes = () => true;
const no = () => false;
const at = (month: number, day: number, minute = 0) => +new Date(2026, month - 1, day, 9, minute);
/** One chat, one message each minute. A text that starts with “> ” is from the agent. */
let chats = 0;
const chat = (month: number, day: number, ...texts: string[]): Line[] => {
  const id = `chat-${++chats}`;
  return texts.map((text, i) => ({
    t: at(month, day, i),
    chat: id,
    by: text.startsWith('> ') ? 'agent' : 'person',
    text: text.replace(/^> /, ''),
  }));
};
const often = (n: number, make: (i: number) => Line[]) =>
  Array.from({ length: n }, (_, i) => make(i)).flat();
const THINGS = ['menu', 'button', 'header', 'chart', 'table', 'export', 'footer', 'sidebar'];

test('your own phrase: a habit of speech that almost no stranger has', () => {
  const lines = often(8, (i) => chat(12, i + 1, `fix the ${THINGS[i]} if at all possible`));
  expect(own_phrase(lines, STRANGERS, yes)?.values).toMatchObject({
    phrase: 'if at all possible',
    messages: '8 messages',
    strangers: '2,066',
    strangers_who_wrote_it: 'one',
  });
  expect(own_phrase(lines, STRANGERS, no)).toBeNull();
  // The same long message again and again is a template.
  const pasted = often(8, (i) =>
    chat(12, i + 1, 'please fix the menu on the page if at all possible'),
  );
  expect(own_phrase(pasted, STRANGERS, yes)).toBeNull();
  // It can stand alone between its marks.
  const alone = often(8, (i) => chat(12, i + 1, `fix the ${THINGS[i]}, if at all possible, today`));
  expect(own_phrase(alone, STRANGERS, yes)?.values.phrase).toBe('if at all possible');
  const common = often(8, (i) => chat(12, i + 1, `fix the ${THINGS[i]}, thank you`));
  expect(own_phrase(common, STRANGERS, yes)).toBeNull();
});

test('when you say no: the pairs, for a reader and without one', () => {
  const answers = [
    '> You’re right. I changed it.',
    '> Sorry, I misread that.',
    '> The menu is blue now.',
  ];
  const lines = [
    ...often(12, (i) =>
      chat(
        12,
        i + 1,
        '> The menu is red.',
        i % 2 ? 'no, it is still green' : 'that is wrong, it is green',
        answers[i % 3]!,
      ),
    ),
    ...chat(12, 20, '> It works.', 'I don’t think that is done', '> It is. I ran it twice.'),
    ...chat(12, 21, '> Done.', 'no worries', '> You’re right.'),
    ...chat(12, 22, '> Done.', 'no more colors please', '> Sorry.'),
    ...chat(12, 23, 'no, this is the first message', '> Sorry.'),
  ];
  const all = times_of_no(lines);
  expect(all).toHaveLength(13);
  expect(all.at(-1)).toMatchObject({
    no: 'I don’t think that is done',
    answer: 'It is. I ran it twice.',
  });
  expect(times_of_no(lines, 5)).toHaveLength(5);
  expect(said_no(all, [12], yes)?.values).toEqual({
    no: '13 times',
    held: 'once',
    you: '“I don’t think that is done”',
    agent: '“It is”',
  });
  expect(said_no(all, [12], yes)?.says).toMatch(/^The last 13 times/);
  expect(said_no(all, [12], yes, true)?.says).toMatch(
    /^In 13 of the times .* Do not say “the last”/,
  );
  expect(said_no(all, [12], no)?.values).toEqual({ no: '13 times', held: 'once' });
  expect(said_no_by_first_words(all)?.values).toEqual({
    no: '13 times',
    gave_in: '8 answers',
    held: '1 answer',
  });
  expect(said_no(all.slice(0, 9), [], yes)).toBeNull();
});

test('the word that went away: only a word that was due in the last month', () => {
  const talk = (month: number) => often(60, (i) => chat(month, 1 + (i % 25), 'please go on'));
  const lines = [
    ...talk(10),
    ...often(20, (i) => chat(10, 1 + i, `move the sidebar ${THINGS[i % 5]}`)),
    ...talk(11),
    ...talk(12),
  ].sort((a, b) => a.t - b.t);
  const december = { from: +new Date(2026, 11, 1), to: +new Date(2027, 0, 1) };
  expect(word_that_went_away(lines, december, yes, is_usual)?.values).toEqual({
    word: 'sidebar',
    then: 'October',
    now: 'December',
    messages: '20 messages',
  });
  expect(word_that_went_away(lines, december, yes, is_usual)?.tile).toEqual([
    '0',
    'times “sidebar”',
  ]);
  const back = [...lines, ...chat(12, 26, 'where are the sidebars')];
  expect(word_that_went_away(back, december, yes, is_usual)?.values.word).not.toBe('sidebar');
  // A quiet December proves nothing.
  const quiet = lines.filter(({ t }) => t < at(12, 1) || t > at(12, 25));
  expect(word_that_went_away(quiet, december, yes, is_usual)).toBeNull();
  // The story of November does not look at December.
  const november = { from: +new Date(2026, 10, 1), to: +new Date(2026, 11, 1) };
  expect(word_that_went_away(back, november, yes, is_usual)?.values.now).toBe('November');
});

test('the month is the month of the person', () => {
  // 1 December 04:30 in London is still 30 November in Los Angeles.
  const now = Date.UTC(2026, 11, 1, 4, 30);
  const lines = [
    ...often(60, (i) => chat(10, 1 + (i % 25), 'move the sidebar please')),
    ...often(60, (i) => chat(11, 1 + (i % 25), 'please go on')),
    { t: now, chat: 'z', by: 'person' as const, text: 'the sidebar' },
  ];
  const until = (to: number, zone: string) =>
    word_that_went_away(lines, { from: Date.UTC(2026, 10, 2), to, zone }, yes, is_usual)?.values;
  expect(until(now, 'America/Los_Angeles')).toMatchObject({ word: 'sidebar', now: 'November' });
  expect(until(now, 'Europe/London')).toBeUndefined();
  // Now the word is back, still in November.
  expect(until(now + 1, 'America/Los_Angeles')).toBeUndefined();
});

test('AI forgot everything, and the project that waited', () => {
  expect(ai_forgot(often(6, (i) => chat(12, i + 1, '/clear', 'go on')))?.values).toEqual({
    times: '6 times',
  });
  expect(ai_forgot(often(4, (i) => chat(12, i + 1, '/clear')))).toBeNull();
  const of = (project: string, list: Line[]) => list.map((line) => ({ ...line, project }));
  const lines = [
    ...of('shop', chat(8, 1, 'start the shop page')),
    ...of('shop', chat(9, 30, 'a long wait before the period')),
    ...of('garden', chat(10, 14, 'fix the menu')),
    ...of('shop', chat(12, 1, 'go on')),
    ...of('garden', chat(12, 14, 'make the menu bigger again')),
    ...of('shop', chat(12, 20, 'go on')),
  ];
  const december = { from: +new Date(2026, 11, 1), to: +new Date(2027, 0, 1) };
  const found = project_that_waited(lines, december, yes);
  expect(found?.values).toEqual({
    days: '62 days',
    project: 'shop',
    left: '30 September',
    back: '1 December',
  });
  const garden = project_that_waited(
    lines.filter(({ project }) => project === 'garden'),
    december,
    yes,
  );
  expect(garden?.says).toContain('“make the menu bigger again”');
  expect(project_that_waited(lines.slice(2, 3), december, yes)).toBeNull();
});

test('I don’t care, and then many words', () => {
  const more =
    'but it must be bigger and calmer and closer to the top and never touch the edge of the page or the menu below it';
  const lines = [
    ...often(3, (i) => chat(12, i + 1, 'I don’t care')),
    ...often(2, (i) => chat(12, i + 5, `i really dont care about the color ${more}`)),
    ...chat(12, 9, 'they said `I don’t care` in the log'),
  ];
  expect(i_dont_care(lines)?.values).toEqual({
    messages: '5 messages',
    went_on: '2',
    words: '20 words',
  });
  expect(i_dont_care(lines.slice(0, 3))).toBeNull();
});

test('in one breath: speech, and not a pasted log', () => {
  const spoken = Array.from({ length: 12 }, () => 'and then the menu goes up').join(' ');
  const log = Array.from({ length: 90 }, (_, i) => `/usr/lib/a${i}`).join(' ');
  const lines = [
    ...chat(12, 1, log, '> ok'),
    ...chat(12, 2, `So ${spoken}. Thanks`, '> Good. I start now.'),
  ];
  expect(in_one_breath(lines, yes)?.values).toEqual({ words: '73 words', answer: '“Good”' });
  expect(in_one_breath(lines, no)?.values).toEqual({ words: '73 words', answer_words: '4 words' });
  expect(in_one_breath(chat(12, 1, 'move the menu', '> ok'), yes)).toBeNull();
});

test('who is right', () => {
  const lines = [
    ...often(7, (i) => chat(12, i + 1, 'the menu is red', '> You’re right, it is red.')),
    ...chat(12, 9, 'you’re right, go on'),
    ...chat(12, 10, 'check it before you say I’m right'),
  ];
  expect(who_is_right(lines, yes)).toMatchObject({
    values: { staff: '7 messages', user: '1 message', once: '“check it before you say I’m right”' },
    must: true,
  });
  expect(who_is_right(lines.slice(0, 8), no)?.must).toBeUndefined();
  expect(who_is_right(lines.slice(0, 2), yes)).toBeNull();
});

test('words for one', () => {
  const lines = [
    ...often(50, (i) =>
      chat(12, 1 + (i % 25), 'please move the menu up', `> ${'word '.repeat(15)}`),
    ),
    ...chat(12, 26, 'please make the answer shorter'),
  ];
  expect(words_for_one(lines, yes)?.values).toEqual({
    ratio: 'three',
    staff: '750 words',
    user: '255 words',
    about: '“please make the answer shorter”',
  });
  expect(words_for_one(lines.slice(0, 20), yes)).toBeNull();
});

test('why is it taking so long: whole questions, and a chat counts once', () => {
  const lines = [
    ...often(4, (i) => chat(12, i + 1, 'why is it taking so long', 'why is it taking so long??')),
    ...often(2, (i) => chat(12, i + 9, i ? 'why are you waiting?' : 'why are you waiting')),
    ...chat(12, 12, 'why is it taking so long', 'why are you waiting'),
  ];
  expect(taking_so_long(lines)?.values).toEqual({
    question: '“why is it taking so long”',
    chats: '5 chats',
    other_question: '“why are you waiting”',
    other_chats: '2 other chats',
  });
  expect(taking_so_long(lines.slice(0, 4))).toBeNull();
});

test('the habit chooses the character, and chance picks one of three', () => {
  const lines = often(100, (i) =>
    chat(12, 1 + (i % 25), i % 2 ? 'continue' : 'please go on with the menu and the table'),
  );
  const leads = [0, 1, 2].map((seed) => character_of(lines, STRANGERS, seed));
  expect(new Set(leads.map(({ lead }) => lead.character)).size).toBe(3);
  expect(leads[0]!.strongest.map(({ character }) => character)).toContain('racer');
  expect(leads[0]!.strongest[0]!.more_than).toBeGreaterThanOrEqual(90);
  expect(character_of(lines, STRANGERS, 7)).toEqual(character_of(lines, STRANGERS, 7));
});

test('the good words name only values that the fact has', () => {
  const said = [
    ...often(12, (i) =>
      chat(
        12,
        i + 1,
        '> The menu is red.',
        'no, it is green',
        i % 2 ? '> Sorry.' : '> You’re right.',
      ),
    ),
    ...often(6, (i) => chat(12, i + 1, '/clear', 'why is it taking so long')),
    ...often(6, (i) =>
      chat(12, i + 13, `move the ${THINGS[i]} if at all possible`, 'I don’t care'),
    ),
  ];
  const all = times_of_no(said);
  const { lead } = character_of(said, STRANGERS, 1);
  const found = [
    own_phrase(said, STRANGERS, yes),
    said_no(all, [], yes),
    said_no(all, [1], no, true),
    said_no_by_first_words(all),
    i_dont_care(said),
    who_is_right(said, yes),
    taking_so_long(said),
    ai_forgot(said),
    who_you_are(lead, undefined),
  ];
  for (const fact of found) {
    expect(fact).not.toBeNull();
    for (const [, id, key] of fact!.good_words.matchAll(/\{(\w+)\.(\w+)\}/g)) {
      expect(id).toBe(fact!.id);
      expect(Object.keys(fact!.values)).toContain(key);
    }
  }
});
