import { bare, count, one_line, says_you_are_right, times, unit } from './wording.ts';

/** One message in a chat in which the person typed. `t` is in milliseconds. The caller gives them in order of time. */
export interface Line {
  readonly t: number;
  readonly text: string;
  readonly by: 'person' | 'agent';
  readonly chat: string;
  /** Only `project_that_waited` reads it. */
  readonly project?: string;
}
/** What strangers in public chats wrote. See `strangers.ts`. */
export interface Strangers {
  readonly people: number;
  /** How many of them ever wrote this phrase. */
  readonly who_wrote: (phrase: string) => number;
  /** For each habit, the share of messages in percent that 0, 5, 10 … 100 of 100 heavy users stay under. */
  readonly habits: Readonly<Record<string, readonly number[]>>;
}
/** Says if a page can show this text. The rules never return a text of a person that it did not let through. */
export type CanQuote = (text: string) => boolean;
/** The same shape as a fact of the month, so that the writer gets all facts in one way. */
export interface Pick {
  readonly id: string;
  readonly scenes: string[];
  readonly tile: [string, string];
  readonly says: string;
  readonly values: Record<string, string>;
  readonly draws: Record<string, unknown>;
  /** The words that the User approved for this story: the title, the turn and the note. */
  readonly good_words: string;
  /** It has a place in each story. */
  readonly must?: boolean;
}

const low = (text: string) => text.toLowerCase().replace(/[’‘`]/g, "'");
const IN_WORDS = 'no one two three four five six seven eight nine ten eleven twelve'.split(' ');
const words_of = (text: string) => text.split(/\s+/).filter(Boolean);
const of_person = (lines: readonly Line[]) => lines.filter(({ by }) => by === 'person');
/** A message without the parts that somebody else wrote: code, addresses, quoted lines and logs. */
const own_words = (text: string) =>
  text
    .replace(/```[^]*?(?:```|$)/g, '\n')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*(?:>|\$|at |\d+[:.|]|[-+]{2,}).*$/gm, '');
/** A phrase is at home in one part of a sentence. */
const clauses = (text: string) =>
  low(own_words(text))
    .split(/[^\p{L}' ]+|\n/u)
    .map((part) => words_of(part.replace(/(?<!\p{L})'|'(?!\p{L})/gu, ' ')));
/** The messages by chat, each chat in order. */
function chats_of(lines: readonly Line[]): Line[][] {
  const chats = new Map<string, Line[]>();
  for (const line of lines) {
    const known = chats.get(line.chat);
    if (known) known.push(line);
    else chats.set(line.chat, [line]);
  }
  return [...chats.values()];
}
/** Each message of the person with the text of the agent before it, the first one after it, and the number of words until the person wrote again. */
function* turns(lines: readonly Line[]) {
  for (const chat of chats_of(lines))
    for (const [i, line] of chat.entries())
      if (line.by === 'person') {
        const before = chat[i - 1];
        const after = chat[i + 1];
        yield {
          line,
          before: before?.by === 'agent' ? before.text : '',
          answer: after?.by === 'agent' ? after.text : '',
          answer_words: () => {
            let words = 0;
            for (let j = i + 1; chat[j]?.by === 'agent'; j++)
              words += words_of(chat[j]!.text).length;
            return words;
          },
        };
      }
}

// ---------- Your own phrase ----------

/** Words of talk. A phrase of these words alone names no subject and nobody. */
const TALK = new Set(
  `
    a about actually again ahead all almost already also always and another any anything anyway are aren't as ask at away back
    basically be because been before being better bit both but by can can't cause come could course definitely did didn't
    do does doesn't doing don't done day each either else end enough especially etc even ever every everything exactly except
    far feel few fine first for from fully get getting give go going good gonna got great guess had has have having hey
    honestly how however i i'd i'll i'm i've idea if in instead into is isn't it it'd it'll it's its just keep kind kinda know last
    least less let let's like literally little long look looks lot lots make makes making many maybe me mean might mind
    more most much must my myself need needs never next nice no nor not nothing now obviously of off oh ok okay on once one only
    or other otherwise ought our out over own part perhaps please point possible possibly pretty probably properly put
    quick quickly quite rather really reason right same say see seem seems should shouldn't simply since so some something
    somehow sort sorry still stuff such sure take tell than that that's the them then there there's these they thing things
    think this those though thought through thus till to together too totally try trying two ultimately understand until up
    us very wait wanna want was wasn't way ways we we'll we're we've well were what what's whatever whatnot when where
    whether which while whole why will with without won't wonder would wouldn't yeah yep yes yet you you'd you'll you're
    you've your
  `
    .trim()
    .split(/\s+/),
);
function* phrases_in(words: readonly string[]) {
  for (let from = 0; from < words.length; from++)
    for (let to = from + 1; to <= Math.min(words.length, from + 4); to++) {
      if (!TALK.has(words[to - 1]!)) break;
      if (to - from > 1) yield { phrase: words.slice(from, to).join(' '), from, to };
    }
}
/** Each phrase of two to four words of talk that a message holds. */
export function phrases_of(text: string): Set<string> {
  const found = new Set<string>();
  for (const words of clauses(text.slice(0, 6000)))
    for (const { phrase } of phrases_in(words)) found.add(phrase);
  return found;
}
interface Use {
  n: number;
  at_edge: number;
  readonly chats: Set<string>;
  readonly around: Set<string>;
}
/** A phrase that ends in one of these stops in the middle. */
const OPEN_END =
  /(?: |^)(?:a|about|and|any|are|as|at|be|but|by|can|could|do|does|each|every|for|from|get|give|had|has|have|how|i|i'd|i'll|i'm|i've|if|in|into|is|it's|its|let|like|make|me|might|much|must|my|need|nor|of|on|or|other|our|own|put|should|so|some|such|than|that|that's|the|their|there's|these|they|this|those|to|too|us|very|want|was|we|we'll|we're|we've|were|what|what's|when|where|whether|which|while|why|will|with|without|would|you|you'd|you'll|you're|you've|your)$/;

/** A phrase that starts with one of these begins in the middle. */
const OPEN_START =
  /^(?:a|are|be|been|being|could|did|does|had|has|have|is|may|might|much|must|nor|of|should|than|the|was|were|will|with|would) /;
/** Says if a phrase is not cut off at its start or its end. */
export const is_whole = (phrase: string) => !OPEN_END.test(phrase) && !OPEN_START.test(phrase);

/** A phrase of the person that almost no stranger ever wrote. */
export function own_phrase(
  lines: readonly Line[],
  strangers: Strangers,
  can_quote: CanQuote,
): Pick | null {
  const used = new Map<string, Use>();
  const known = new Set<string>();
  for (const { text, chat } of of_person(lines)) {
    // The same message again is a habit of the clipboard, not of speech.
    const whole = bare(text).slice(0, 200);
    if (known.has(whole) && words_of(whole).length > 6) continue;
    known.add(whole);
    const here = new Set<string>();
    const parts = clauses(text.slice(0, 6000));
    const all = parts.flat();
    let start = 0;
    for (const words of parts) {
      for (const { phrase, from, to } of phrases_in(words)) {
        if (here.has(phrase)) continue;
        here.add(phrase);
        let use = used.get(phrase);
        if (!use)
          used.set(phrase, (use = { n: 0, at_edge: 0, chats: new Set(), around: new Set() }));
        use.n++;
        use.chats.add(chat);
        use.at_edge += Number(from === 0 || to === words.length);
        // A phrase between two marks has no words around it, so the words behind the marks count.
        const [near, at] = to - from === words.length ? [all, start] : [words, 0];
        const words_at = (a: number, b: number) =>
          near.slice(Math.max(0, at + a), at + b).join(' ');
        use.around.add(`${words_at(from - 2, from)}|${words_at(to, to + 2)}`);
      }
      start += words.length;
    }
  }
  const [best] = [...used]
    // A habit of speech stands at the start or the end of what is said, in many sentences. A piece of a template does not.
    .filter(
      ([phrase, { n, at_edge, chats, around }]) =>
        n >= 5 &&
        chats.size >= 3 &&
        at_edge >= n * 0.5 &&
        around.size >= n * 0.5 &&
        is_whole(phrase),
    )
    .map(([phrase, { n }]) => ({ phrase, n, others: strangers.who_wrote(phrase) }))
    .filter(({ phrase, others, n }) => others <= 8 && others < n && can_quote(phrase))
    .sort(
      (a, b) =>
        b.n / (b.others + 1) - a.n / (a.others + 1) ||
        b.phrase.length - a.phrase.length ||
        (a.phrase < b.phrase ? -1 : 1),
    );
  if (!best) return null;
  const { phrase, n, others } = best;
  const all = count(strangers.people);
  return {
    id: 'own_phrase',
    scenes: ['strangers'],
    good_words:
      'You wrote “{own_phrase.phrase}” in {own_phrase.messages}. / Of {own_phrase.strangers} strangers, {own_phrase.strangers_who_wrote_it} ever wrote it.',
    tile: [count(n), `times “${phrase}”`],
    says: `The User wrote “${phrase}” in ${count(n)} messages. Of ${all} strangers in public chats with ChatGPT, ${others ? IN_WORDS[others]! : 'none'} ever wrote it.`,
    values: {
      phrase,
      messages: unit(n, 'message'),
      strangers: all,
      strangers_who_wrote_it: others ? IN_WORDS[others]! : 'none',
    },
    draws: { phrase, n, others, people: strangers.people },
  };
}

// ---------- When you say no ----------

const NO =
  /^\W*(?:no\b(?=\W*$|\W*[,.!;:—–-]|(?: no)* (?:i|it|it's|that|that's|this|you|you're|the|don't|dont|not|we|please|wait|stop|way|sorry)\b)|nope\b|nah\b|wrong\b|that(?:'?s| is) (?:not|wrong|incorrect)\b|this is(?:n't| not| wrong)\b|i (?:don't|dont|do not) (?:think|agree)\b|i disagree\b|not (?:right|true|what)\b|you'?re wrong\b|you are wrong\b|but (?:no|that'?s)\b)|\b(?:i disagree|i don't agree|you'?re wrong|you are wrong|that(?:'?s| is) (?:not true|not right|wrong|incorrect))\b/;
const GAVE_IN =
  /\byou(?:'re| are) (?:\w+ )?(?:right|correct)\b|\bgood (?:point|catch|call)\b|\bfair (?:enough|point)\b|\bmy (?:mistake|bad|error)\b|\bi was wrong\b|\bagreed\b|\bsorry\b|\bapolog(?:i[sz]e|ies)\b|\bi (?:misread|misunderstood|got (?:that|it|this) wrong|should have)\b|\bunderstood\b|\bgot it\b/;
const HELD =
  /\bi (?:still (?:think|believe|recommend|see)|stand by|disagree|don't agree|do not agree|(?:would|'d) (?:still|push back|keep))\b|\bi'd (?:still|push back|keep)\b|^\W*(?:(?:no, |yes, )?it (?:does|is|did|was)(?=\s*(?:[.,;:]|$))|(?:actually,? )?(?:it|that|this) (?:is|was) (?:actually )?(?:correct|right|true|expected|intended)\b(?! that\b)|i checked,? and it)\b/;

export interface No {
  readonly t: number;
  /** What the person wrote. */
  readonly no: string;
  /** The start of the answer. */
  readonly answer: string;
}
/** The last times that the person said no to an agent, and how its answer began. An agent can read these and say which answers held on to their view. */
export function times_of_no(lines: readonly Line[], most = 100): No[] {
  const found: No[] = [];
  for (const { line, before, answer } of turns(lines))
    if (before && answer && NO.test(low(line.text).slice(0, 300)))
      found.push({ t: line.t, no: one_line(line.text), answer: one_line(answer).slice(0, 240) });
  return found.sort((a, b) => a.t - b.t).slice(-most);
}
/** What the start of an answer shows without a reader. An answer that says neither is “other”. */
export function reads_as(answer: string): 'gave in' | 'held on' | 'other' {
  const start = words_of(low(answer)).slice(0, 30).join(' ');
  return GAVE_IN.test(start) ? 'gave in' : HELD.test(start) ? 'held on' : 'other';
}
/** For a reader who judged each answer. `held` holds the places in `all` of the answers that held on to their view. */
export function said_no(
  all: readonly No[],
  held: readonly number[],
  can_quote: CanQuote,
  /** `all` leaves some pairs out, so it is not “the last” ones. */
  is_sample = false,
): Pick | null {
  if (all.length < 10) return null;
  const one = held
    .map((i) => all[i]!)
    .find(
      ({ no, answer }) =>
        words_of(no).length <= 14 && can_quote(no) && first_sentence(answer, can_quote),
    );
  const example = one && { you: one.no, agent: first_sentence(one.answer, can_quote)! };
  return {
    id: 'said_no',
    scenes: ['grid'],
    good_words: `${is_sample ? 'We looked at {said_no.no} that you told us “no”. /' : 'The last {said_no.no} that you told us “no”,'} ${is_sample ? 'We' : 'we'} held on to our view ${held.length ? '{said_no.held}' : 'in none of them'}.${example ? ' / You: {said_no.you}. Us: {said_no.agent}.' : ''}`,
    tile: [`${count(held.length)} of ${count(all.length)}`, 'times we held on'],
    says: `${is_sample ? `In ${count(all.length)} of the times that the User told the staff “no”` : `The last ${count(all.length)} times that the User told the staff “no”`}, the staff held on to its view ${held.length ? times(held.length) : 'in none of them'}.${is_sample ? ' Do not say “the last”.' : ''}${example ? ` One of them. User: “${example.you}”. Staff: “${example.agent}”.` : ''}`,
    values: {
      no: unit(all.length, 'time'),
      held: held.length ? times(held.length) : 'none',
      ...(example && { you: `“${example.you}”`, agent: `“${example.agent}”` }),
    },
    draws: { all: all.length, some: held.length },
  };
}
/** For a page without a reader. It says only what the first words of each answer show. */
export function said_no_by_first_words(all: readonly No[]): Pick | null {
  const gave_in = all.filter(({ answer }) => reads_as(answer) === 'gave in').length;
  const held = all.filter(({ answer }) => reads_as(answer) === 'held on').length;
  if (all.length < 10 || gave_in < 3) return null;
  return {
    id: 'said_no',
    scenes: ['grid'],
    good_words: `The last {said_no.no} that you told us “no”, {said_no.gave_in} gave in at once. / ${held ? '{said_no.held}' : 'None'} held on.`,
    tile: [`${count(gave_in)} of ${count(all.length)}`, 'times we gave in at once'],
    says: `The last ${count(all.length)} times that the User told the staff “no”, ${count(gave_in)} answers of the staff gave in at once, with first words such as “you’re right”, “sorry” or “got it”. ${held ? `${count(held)} answers began by holding on to their view.` : 'No answer began with words that held on to its view.'} The other answers began with neither.`,
    values: {
      no: unit(all.length, 'time'),
      gave_in: unit(gave_in, 'answer'),
      held: held ? unit(held, 'answer') : 'none',
    },
    draws: { all: all.length, some: gave_in },
  };
}
function first_sentence(answer: string, can_quote: CanQuote): string | null {
  const text = one_line(answer)
    .split(/(?<=[.!?])\s/)[0]!
    .replace(/[.\s]+$/, '');
  return text && words_of(text).length <= 14 && can_quote(text) ? text : null;
}

// ---------- The word that went away ----------

/** The first moment of the period and the first moment after it. `zone` is where the person lives. Without it, the zone of the computer counts. */
export interface Period {
  readonly from: number;
  readonly to: number;
  readonly zone?: string;
}
/** Asking for the day in a zone is slow, and many lines have the same quarter of an hour. */
function days_in(zone?: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
  const known = new Map<number, { month: number; day: number }>();
  return (t: number) => {
    const quarter = Math.floor(t / 900_000);
    let found = known.get(quarter);
    if (!found) {
      const [day, month, year] = parts.format(t).split('/').map(Number);
      known.set(quarter, (found = { month: year! * 12 + month! - 1, day: day! }));
    }
    return found;
  };
}
const name_of_month = (month: number) =>
  new Date(Date.UTC(Math.floor(month / 12), month % 12, 1)).toLocaleDateString('en-GB', {
    month: 'long',
    timeZone: 'UTC',
  });

/** A word of an earlier month that the last month does not have. `lines` also holds the months before `from`. */
export function word_that_went_away(
  lines: readonly Line[],
  { from, to, zone }: Period,
  can_quote: CanQuote,
  is_usual: (word: string) => boolean,
): Pick | null {
  const day_of = days_in(zone);
  const last = day_of(Math.min(to - 1, lines.at(-1)?.t ?? 0)).month;
  if (last < day_of(from).month) return null;
  const months = new Map<
    number,
    { sent: number; words: Map<string, { n: number; days: Set<number> }> }
  >();
  for (const { t, text } of of_person(lines)) {
    if (t >= to) continue;
    const { month, day } = day_of(t);
    let known = months.get(month);
    if (!known) months.set(month, (known = { sent: 0, words: new Map() }));
    known.sent++;
    for (const word of new Set(clauses(text).flat())) {
      if (word.length < 4 || word.includes("'")) continue;
      const row = known.words.get(word) ?? { n: 0, days: new Set() };
      row.n++;
      row.days.add(day);
      known.words.set(word, row);
    }
  }
  const now = months.get(last);
  if (!now) return null;
  const roots = (word: string) => [word, `${word}s`, word.replace(/s$/, '')];
  const [best] = [...months]
    .filter(([month]) => month < last && month >= last - 11)
    .flatMap(([month, { sent, words }]) =>
      [...words].map(([word, { n, days }]) => ({
        month,
        word,
        n,
        days: days.size,
        due: (n / sent) * now.sent,
      })),
    )
    // “None” means something only if the word was due in this month too.
    .filter(
      ({ word, n, days, due }) =>
        n >= 8 &&
        days >= 2 &&
        due >= 5 &&
        !is_usual(word) &&
        !TALK.has(word) &&
        !roots(word).some((one) => now.words.has(one)) &&
        can_quote(word),
    )
    .sort((a, b) => b.due - a.due || b.n - a.n || (a.word < b.word ? -1 : 1));
  if (!best) return null;
  const then = name_of_month(best.month);
  const today = name_of_month(last);
  return {
    id: 'word_that_went_away',
    scenes: ['gone'],
    good_words:
      'In {word_that_went_away.then} you wrote “{word_that_went_away.word}” in {word_that_went_away.messages}. / In {word_that_went_away.now}, in none.',
    // The last page has the name of this month as its title, so its card tells this month.
    tile: ['0', `times “${best.word}”`],
    says: `In ${then} the User wrote “${best.word}” in ${count(best.n)} messages. In ${today}, in none.`,
    values: { word: best.word, then, now: today, messages: unit(best.n, 'message') },
    draws: { word: best.word, then, now: today, n: best.n },
  };
}

// ---------- I don't care ----------

const CARE =
  /\bi (?:really |honestly |genuinely |actually |just )?(?:don't|dont|do not) (?:really |actually )?care\b/;
export function i_dont_care(lines: readonly Line[]): Pick | null {
  let n = 0;
  let went_on = 0;
  for (const { text } of of_person(lines)) {
    const own = low(own_words(text));
    const found = CARE.exec(own);
    if (!found) continue;
    n++;
    if (words_of(own.slice(found.index + found[0].length)).length >= 20) went_on++;
  }
  if (n < 4) return null;
  return {
    id: 'i_dont_care',
    scenes: ['shrug'],
    good_words: `You wrote “I don’t care” in {i_dont_care.messages}.${went_on ? ' / In {i_dont_care.went_on} of them, you then went on for {i_dont_care.words} or more.' : ''}`,
    tile: [count(n), 'times “I don’t care”'],
    says: `The User wrote “I don’t care” in ${count(n)} messages.${went_on ? ` In ${count(went_on)} of them, the User then went on for 20 words or more.` : ''}`,
    values: {
      messages: unit(n, 'message'),
      ...(went_on && { went_on: count(went_on), words: '20 words' }),
    },
    draws: { n, went_on },
  };
}

// ---------- In one breath ----------

/** Text of a machine has many marks or long tokens. */
const is_speech = (text: string) =>
  !/[{}<>=|\\_*#~\t]|\/\w+\/|\w\.\w|\d{5}/.test(text) &&
  words_of(text).every((word) => word.length <= 24) &&
  (text.match(/[^\p{L}\s'’]/gu) ?? []).length <= words_of(text).length / 20;
export function in_one_breath(lines: readonly Line[], can_quote: CanQuote): Pick | null {
  let best = { words: 0, answer: '', answer_words: () => 0 };
  for (const { line, answer, answer_words } of turns(lines))
    for (const sentence of own_words(line.text).split(/[.!?\n;:]+/)) {
      const words = words_of(sentence).length;
      if (words > best.words && is_speech(sentence)) best = { words, answer, answer_words };
    }
  if (best.words < 40) return null;
  const answer = first_sentence(best.answer, can_quote);
  const its = answer === null ? best.answer_words() : 0;
  return {
    id: 'in_one_breath',
    scenes: ['breath'],
    good_words: `Your longest sentence has {in_one_breath.words} and no full stop.${answer ? ' / Us: {in_one_breath.answer}.' : its ? ' / We answered in {in_one_breath.answer_words}.' : ''}`,
    tile: [unit(best.words, 'word'), 'in one sentence'],
    says: `The longest sentence of the User has ${count(best.words)} words and no full stop.${answer ? ` The answer of the staff began: “${answer}”.` : its ? ` The staff answered in ${unit(its, 'word')}.` : ''}`,
    values: {
      words: unit(best.words, 'word'),
      ...(answer && { answer: `“${answer}”` }),
      ...(its && { answer_words: unit(its, 'word') }),
    },
    draws: { n: best.words },
  };
}

// ---------- Who is right ----------

export function who_is_right(
  lines: readonly Line[],
  can_quote: CanQuote,
  always_from = 6,
): Pick | null {
  let staff = 0;
  let user = 0;
  let last = '';
  for (const { by, text } of lines) {
    if (by === 'agent') staff += Number(says_you_are_right(text));
    else if (says_you_are_right(text)) user++;
    else if (
      /\b(?:you'?re|you are|i'?m|i am) (?:\w+ )?right\b/.test(low(text)) &&
      words_of(text).length <= 16 &&
      can_quote(one_line(text))
    )
      last = one_line(text);
  }
  if (staff < 2) return null;
  return {
    id: 'you_are_right',
    scenes: ['towers'],
    good_words: `We told you “you are right” in {you_are_right.staff}. / You told us in {you_are_right.user}.${last ? ' / Once you wrote {you_are_right.once}.' : ''}`,
    tile: [`${count(staff)} to ${count(user)}`, '“you are right”'],
    says: `The staff told the User “you are right” in ${count(staff)} messages. The User told them in ${user ? count(user) : 'none'}.${last ? ` Once the User wrote: “${last}”.` : ''}`,
    values: {
      staff: unit(staff, 'message'),
      user: user ? unit(user, 'message') : 'none',
      ...(last && { once: `“${last}”` }),
    },
    draws: { a: staff, b: user, labels: ['us', 'you'] },
    ...(staff >= always_from && { must: true }),
  };
}

// ---------- Three words for one ----------

const TOO_LONG =
  /\b(?:too (?:long|wordy|verbose|many words|much text)|shorter|(?:less|fewer) words|be (?:brief|concise)|tl;?dr|keep it short|not (?:going to )?read(?:ing)?)\b/;
export function words_for_one(lines: readonly Line[], can_quote: CanQuote): Pick | null {
  let yours = 0;
  let ours = 0;
  let about = '';
  for (const { by, text } of lines) {
    const n = words_of(text).length;
    if (by === 'agent') ours += n;
    else {
      yours += n;
      if (n <= 14 && TOO_LONG.test(low(text)) && can_quote(one_line(text))) about = one_line(text);
    }
  }
  const ratio = Math.round(ours / yours);
  if (yours < 200 || ratio < 2) return null;
  const said = IN_WORDS[ratio] ?? count(ratio);
  return {
    id: 'words_for_one',
    scenes: ['talk'],
    good_words: `For each word that you wrote, we wrote {words_for_one.ratio}. / ${about ? 'Once you wrote {words_for_one.about}.' : 'That is {words_for_one.staff}. You wrote {words_for_one.user}.'}`,
    tile: [`${count(ratio)} to 1`, 'our words to yours'],
    says: `For each word that the User wrote, the staff wrote ${said}: ${count(ours)} words to ${count(yours)}.${about ? ` The User once wrote: “${about}”.` : ''}`,
    values: {
      ratio: said,
      staff: unit(ours, 'word'),
      user: unit(yours, 'word'),
      ...(about && { about: `“${about}”` }),
    },
    draws: { ratio, a: ours, b: yours },
  };
}

// ---------- What's taking so long ----------

/** Whole questions, so that the page quotes the words and never the rest of the message. Without a question here, the words that the rule finds are the question. */
const WAITING: readonly (readonly [string, RegExp])[] = [
  ['what’s taking so long', /\bwhat(?:'?s| is) taking (?:you )?so long\b/],
  ['why is it taking so long', /\bwhy (?:is (?:it|this|that)|are you) taking so long\b/],
  ['', /\bwhy are you (?:idle|waiting|(?:so )?slow|not (?:working|moving)|doing nothing)\b/],
  ['why did you stop', /\bwhy (?:did|have|'?ve) you (?:just )?stop(?:ped)?\b/],
  ['are you stuck', /\bare (?:you|u) stuck\b/],
  ['are you still there', /\b(?:are )?(?:you|u) still (?:there|here|alive|working)\b/],
  ['are you done', /\bare (?:you|u) (?:done|finished|ready)\b/],
  ['is it done', /\bis (?:it|this|that) (?:done|finished|ready)(?: yet)?\b/],
  ['how much longer', /\bhow (?:much|many) (?:longer|more time|more minutes)\b/],
  ['how long will it take', /\bhow long (?:will|does|is) (?:it|this|that)\b/],
  ['any update', /\bany (?:update|news|progress)s?\b/],
  ['hello?', /^\W*(?:hello|hey|yo)\W*\?\W*$/],
];
export function taking_so_long(lines: readonly Line[]): Pick | null {
  const chats = new Map<string, Set<string>>();
  for (const { text, chat } of of_person(lines)) {
    if (text.length > 600) continue;
    for (const [known, rule] of WAITING) {
      const found = rule.exec(low(text));
      if (!found) continue;
      const question = known || found[0];
      (chats.get(question) ?? chats.set(question, new Set()).get(question)!).add(chat);
      break;
    }
  }
  const asked = [...chats].sort((a, b) => b[1].size - a[1].size);
  const [first] = asked;
  if (!first || first[1].size < 3) return null;
  // “In others” must be true, so a chat counts for one question.
  const [second] = asked
    .slice(1)
    .map(
      ([question, all]) =>
        [question, [...all].filter((chat) => !first[1].has(chat)).length] as const,
    )
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1]);
  const n = first[1].size;
  return {
    id: 'taking_so_long',
    scenes: ['sign'],
    good_words: `You asked {taking_so_long.question} in {taking_so_long.chats}.${second ? ' / In {taking_so_long.other_chats} you asked {taking_so_long.other_question}.' : ''}`,
    tile: [unit(n, 'chat'), `with “${first[0]}”`],
    says: `The User asked “${first[0]}” in ${unit(n, 'chat')}.${second ? ` In ${count(second[1])} others, the User asked “${second[0]}”.` : ''}`,
    values: {
      question: `“${first[0]}”`,
      chats: unit(n, 'chat'),
      ...(second && {
        other_question: `“${second[0]}”`,
        other_chats: unit(second[1], 'other chat'),
      }),
    },
    draws: { titles: asked.slice(0, 6).map(([question]) => question) },
  };
}

// ---------- AI forgot everything ----------

/** Only an agent in a terminal has these commands. */
export function ai_forgot(lines: readonly Line[]): Pick | null {
  const n = of_person(lines).filter(({ text }) => /^\/(?:clear|new)\b/.test(text)).length;
  if (n < 5) return null;
  return {
    id: 'forget',
    scenes: ['pile'],
    good_words:
      'You made us forget everything {forget.times}. / Each time, we started from nothing.',
    tile: [count(n), 'times “/clear”'],
    says: `The User typed “/clear” or “/new” ${times(n)}. Each time the staff forgot the whole conversation and started from nothing.`,
    values: { times: unit(n, 'time') },
    draws: { n, mark: '/clear' },
  };
}

// ---------- The project that waited ----------

const DAY = 86_400_000;
/** The longest wait that ended in the period. `lines` also holds the months before it, and each line of the person needs its `project`. The caller hides the name in `values.project` where it must. */
export function project_that_waited(
  lines: readonly Line[],
  { from, to, zone }: Period,
  can_quote: CanQuote,
): Pick | null {
  const date = (t: number) =>
    new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: zone });
  const latest = new Map<string, number>();
  let best = { project: '', left: 0, back: 0, text: '' };
  for (const { t, text, project } of of_person(lines)) {
    if (!project || t >= to || text.startsWith('/')) continue;
    const left = latest.get(project);
    if (left !== undefined && t >= from && t - left > best.back - best.left)
      best = { project, left, back: t, text: one_line(text) };
    latest.set(project, t);
  }
  const days = Math.floor((best.back - best.left) / DAY);
  if (days < 7) return null;
  const words = words_of(best.text).length;
  const quote = words >= 3 && words <= 16 && can_quote(best.text);
  return {
    id: 'came_back',
    scenes: ['calendar'],
    good_words:
      'You left {came_back.project} alone for {came_back.days}. / On {came_back.back}, you came back.',
    tile: [unit(days, 'day'), 'one project waited'],
    says: `The longest time that the User left a project alone and then came back: {came_back.project} waited ${unit(days, 'day')}, from ${date(best.left)} to ${date(best.back)}.${quote ? ` The User came back with the words “${best.text}”.` : ''}`,
    values: {
      days: unit(days, 'day'),
      project: best.project,
      left: date(best.left),
      back: date(best.back),
    },
    draws: { n: days },
  };
}

// ---------- The habit that chooses the character ----------

const HABITS: readonly {
  character: string;
  does: string;
  /** The same, said to the person. */
  you: string;
  rule: (text: string, words: number) => boolean;
}[] = [
  {
    character: 'racer',
    does: 'tells AI to go on',
    you: 'tell AI to go on',
    rule: (text, words) =>
      words <= 8 &&
      /^\W*(?:continue|go on|keep going|carry on|next|more|again|now|done|go)\b/.test(text),
  },
  {
    character: 'wizard',
    does: 'says “actually”, “wait” or “instead”',
    you: 'say “actually”, “wait” or “instead”',
    rule: (text) =>
      /\b(?:actually|wait|never ?mind|on second thought|scrap that|instead)\b/.test(text),
  },
  {
    character: 'officer',
    does: 'wants a check or a test, or finds a fault',
    you: 'ask for a check or find a fault',
    rule: (text) =>
      /\b(?:check|test|verify|review|you sure|proof|wrong|incorrect|mistake)\w*\b/.test(text),
  },
  {
    character: 'painter',
    does: 'talks about colors and design',
    you: 'talk about colors and design',
    rule: (text) =>
      /\b(?:colou?r\w*|design\w*|icons?|fonts?|layout|looks? (?:better|good|nicer)|beautiful|style|visual\w*|logo)\b/.test(
        text,
      ),
  },
  {
    character: 'centurion',
    does: 'gives orders of four words or fewer',
    you: 'give orders of four words or fewer',
    rule: (_, words) => words <= 4,
  },
  {
    character: 'daisy',
    does: 'says please, thanks, cool and perfect',
    you: 'say please, thanks, cool and perfect',
    rule: (text) =>
      /\b(?:please|pls|thanks|thank you|thx|sorry|cool|great|perfect|nice)\b/.test(text),
  },
  {
    character: 'sage',
    does: 'writes 100 words or more',
    you: 'write 100 words or more',
    rule: (_, words) => words >= 100,
  },
  {
    character: 'owl',
    does: 'asks and asks',
    you: 'ask a question',
    rule: (text) => /\?|^\W*(?:why|what|how|where|who|when|is|are|can|do|does)\b/.test(text),
  },
];
/** How many of 100 messages show each habit. */
export function shares_of(texts: readonly string[]): Record<string, number> {
  const all = texts.map((text) => [low(text), words_of(text).length] as const);
  return Object.fromEntries(
    HABITS.map(({ character, rule }) => [
      character,
      (100 * all.filter(([text, words]) => rule(text, words)).length) / Math.max(1, all.length),
    ]),
  );
}
export interface Habit {
  readonly character: string;
  readonly does: string;
  readonly you: string;
  /** Of 100 heavy users of ChatGPT, so many do it less often. */
  readonly more_than: number;
}
/** The three strongest habits. Chance picks one of them, always the same one for the same `seed`. */
export function character_of(
  lines: readonly Line[],
  strangers: Strangers,
  seed: number,
): { readonly lead: Habit; readonly strongest: readonly Habit[] } {
  const shares = shares_of(of_person(lines).map(({ text }) => text));
  const strongest = HABITS.map(({ character, does, you }) => {
    const steps = strangers.habits[character]!;
    const under = steps.filter((step) => step < shares[character]!).length;
    return { character, does, you, more_than: Math.min(99, Math.max(0, under - 1) * 5) };
  })
    .sort((a, b) => b.more_than - a.more_than || (a.character < b.character ? -1 : 1))
    .slice(0, 3);
  // A habit that half of all people have more often says nothing about this person.
  const real = strongest.filter(({ more_than }) => more_than >= 50);
  const from = real.length ? real : strongest.slice(0, 1);
  return { lead: from[Math.abs(Math.trunc(seed)) % from.length]!, strongest };
}
/** The screen that says who leads the staff. `cast` holds who stands in the row, and the lead is the first. */
export function who_you_are(
  { character, does, you, more_than }: Habit,
  cast?: readonly unknown[],
): Pick {
  const others = more_than >= 50 ? `${more_than} of 100 people` : '';
  return {
    id: 'character',
    scenes: ['spotlight'],
    good_words: `You are the {character.character}.${others ? ' / You {character.habit} more often than {character.others}.' : ''}`,
    tile: [`The ${character}`, 'your character'],
    says: `The character of the User is the ${character}, who ${does}.${others ? ` The User does that more often than ${more_than} of 100 heavy users of ChatGPT in public chats.` : ''}`,
    values: { character, habit: you, ...(others && { others }) },
    draws: { cast },
    must: true,
  };
}
