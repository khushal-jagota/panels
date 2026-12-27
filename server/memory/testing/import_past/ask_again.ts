/**
 * Asks the second reader again about pages that an earlier run gave to it, with the code of today. The
 * words, the messages and the order are the same as then, so only the question itself is new.
 */
import type { Database } from '../../../core/database/contracts.ts';
import { place_of } from '../../learning/exact_words.ts';
import { LearningQueue } from '../../learning/queue.ts';
import { fault_of, type PageOfTheUser } from '../../learning/second_reader.ts';
import type { ReaderAnswer } from './lists.ts';

/** The first of the two questions has all that the page needs. */
export type KeptQuestion = ReaderAnswer & { readonly question: string };
export interface AskedAgain {
  readonly title: string;
  readonly text: string;
  readonly time: number;
  /** Null when the page can stand now. */
  readonly fault: string | null;
  readonly answers: readonly string[];
}
const WORDS = /^The words of the User: (".*")$/gm;

/** The page as the memory gave it to the second reader. */
export function kept_page(
  database: Database,
  { title, text, question }: KeptQuestion,
): PageOfTheUser {
  const queue = new LearningQueue(database);
  const messages = database
    .read((sql) => sql.all<{ note: string }>('SELECT note FROM learning_notes'))
    .flatMap(({ note }) => queue.own_words(note));
  const quoted = [...question.matchAll(WORDS)].map(([, quoted_words]) => {
    const words = JSON.parse(quoted_words!) as string;
    const message = messages
      .filter((one) => place_of(one.text, words) !== null && question.includes(one.answers))
      .sort((a, b) => b.answers.length - a.answers.length)[0];
    if (!message) throw new Error(`No message has these words: ${words}`);
    return { words, message };
  });
  return { title, text, quoted };
}

/** One question at a time. What `asked` has already is not paid again. */
export async function ask_again(options: {
  readonly database: Database;
  readonly questions: readonly KeptQuestion[];
  readonly times: number;
  readonly asked: readonly AskedAgain[];
  ask(text: string): Promise<string>;
  /** False when the run must stop here. */
  keep(result: AskedAgain): Promise<boolean>;
}): Promise<void> {
  const id = (one: Pick<AskedAgain, 'title' | 'text' | 'time'>) =>
    JSON.stringify([one.title, one.text, one.time]);
  const done = new Set(options.asked.map(id));
  for (let time = 1; time <= options.times; time++)
    for (const question of options.questions) {
      const { title, text } = question;
      if (done.has(id({ title, text, time }))) continue;
      const answers: string[] = [];
      const fault = await fault_of(kept_page(options.database, question), async (asked) => {
        answers.push(await options.ask(asked));
        return answers.at(-1)!;
      });
      if (!(await options.keep({ title, text, time, fault, answers }))) return;
    }
}
