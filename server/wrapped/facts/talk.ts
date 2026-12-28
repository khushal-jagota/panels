import type { ReadSql } from '../../core/database/contracts.ts';
import type { Fact, SceneKind } from '../contracts.ts';
import {
  character_of,
  i_dont_care,
  in_one_breath,
  own_phrase,
  project_that_waited,
  reads_as,
  said_no,
  taking_so_long,
  times_of_no,
  who_is_right,
  who_you_are,
  word_that_went_away,
  words_for_one,
  type CanQuote,
  type Habit,
  type Line,
  type No,
  type Pick,
} from '../logic/picks.ts';
import { can_show_title } from '../logic/private.ts';
import { STRANGERS } from '../logic/strangers.ts';
import { is_usual } from '../logic/wording.ts';
import { read_year, type MonthRecord } from '../record.ts';

/** The judge gets this many texts for one quotation, so that one is left when it keeps some out. */
const CHOICES = 4;
/** The reader of the answers gets this many, and this much of a “no”. */
const ANSWERS_TO_READ = 100;
const START_OF_A_NO = 160;
/** With fewer messages, a habit is only chance. */
const ENOUGH_MESSAGES = 20;

/** The times that the person said no, without the lines that the list of private words stops. */
export function answers_to_no(talk: readonly Line[], can_read: CanQuote): No[] {
  const nos = times_of_no(talk, Infinity)
    .map((one) => ({
      ...one,
      no: one.no.length > START_OF_A_NO ? `${one.no.slice(0, START_OF_A_NO)}…` : one.no,
    }))
    .filter(({ no, answer }) => can_read(no) && can_read(answer))
    .slice(-ANSWERS_TO_READ);
  // With too few of them there is no fact, and no agent reads them for nothing.
  return said_no(nos, [], () => false) ? nos : [];
}

const as_fact = (pick: Pick, more: Partial<Fact> = {}): Fact => ({
  ...{ ...pick, scenes: pick.scenes as SceneKind[], quotes_talk: true },
  ...more,
});

export function facts_of_talk(
  sql: ReadSql,
  record: MonthRecord,
  zone: string,
  talk: readonly Line[],
  nos: readonly No[],
  /** The places in `nos` of the answers that held on to their view. Null before the agent read them. */
  held: readonly number[] | null,
  /** The judge spoke. Without a reader of the answers there is then no fact about them. */
  is_judged: boolean,
): Fact[] {
  const { from, to } = record.edges;
  const year = read_year(sql, record.month, zone);
  const month = { from: from * 1000, to: to * 1000, zone };
  const places = [...nos.keys()].filter((i) => reads_as(nos[i]!.answer) !== 'gave in');
  const is_likely = (i: number) => Number(reads_as(nos[i]!.answer) === 'held on');
  const perhaps_held = places.sort((a, b) => is_likely(b) - is_likely(a));
  const rules: ((can_quote: CanQuote) => Pick | null)[] = [
    (can_quote) => who_is_right(talk, can_quote),
    (can_quote) => own_phrase(talk, STRANGERS, can_quote),
    (can_quote) =>
      held || !is_judged ? said_no(nos, held ?? perhaps_held, can_quote, true) : null,
    (can_quote) => word_that_went_away(year, month, can_quote, is_usual),
    () => i_dont_care(talk),
    (can_quote) => in_one_breath(talk, can_quote),
    (can_quote) => words_for_one(talk, can_quote),
    () => taking_so_long(talk),
    (can_quote) => project_that_waited(year, month, can_quote),
  ];
  return rules.flatMap((rule) => {
    const pick = record.quote_with(rule, CHOICES);
    if (!pick) return [];
    const { project } = pick.values;
    if (project && !can_show_title(project)) return [];
    return [as_fact(pick, project ? { hidden: { project: 'one project' } } : {})];
  });
}

/** The player knows the staff and puts the character in front of them. */
export const fact_of_character = (habit: Habit): Fact =>
  as_fact(who_you_are(habit, []), { draws: {} });
/** The habit that chance picked from the strongest ones. */
export function habit_of(talk: readonly Line[], seed: number): Habit | null {
  const enough = talk.filter(({ by }) => by === 'person').length >= ENOUGH_MESSAGES;
  return enough ? character_of(talk, STRANGERS, seed).lead : null;
}
