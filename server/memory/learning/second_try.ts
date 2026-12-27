/**
 * The second reader is strict, so it also stops pages that are nearly right. An agent then writes
 * the page one more time. It sees no more than the reader saw, and it can also drop the page.
 */
import { is_record } from '../../core/records.ts';
import { framed_question, json_answer } from './json_question.ts';
import { page_part, words_part, type PageOfTheUser } from './second_reader.ts';

const ORDER = `An agent wrote a page about what a User wants, from words of that User. Agents follow the page in later work, so a page with a wrong meaning does harm. A reader stopped this page, because it did not clearly say what the User means. Write the page again, or drop it. The data has the words of the User, then the page, then two lines of the reader.

Only the words of the User count. What a message answers shows what the User talks about, and it is never the User's view. The lines of the reader show where to look. They can be wrong, so take no word from them.

1. Take out each wish, rule, reason and detail that the User did not say. A question is no wish. A step for one case is no rule for all cases.
2. Each word that changes the meaning, such as "for now", "only" or "always", must stand in the words of the User. What the User is sure of stays sure, and a guess stays a guess.
3. The new page must not be wider than the old one or name a new thing. If a part is right already, say it nearer to the words of the User.
4. Say in one line what an agent does differently in later work because of the new page. Name the thing and the act. "Sends only useful updates" or "writes better" is no answer, because it does not say what is useful or better.

Drop the page if you cannot see what the User means, if you have no answer to point 4, or if the page only tells about one moment or one piece of work that is then over. A dropped page is no loss.

Answer with JSON only: {"the_user_said":"the words that the new page rests on, letter by letter","later_work":"the line of point 4, or empty","drop":true or false,"title":"the new title, or empty","text":"the new text, or empty"}`;

/** Null when the agent drops the page or names no use for it. An answer that nobody can read drops it too. */
export async function written_again(
  page: PageOfTheUser,
  lines_of_the_reader: string,
  ask: (text: string) => Promise<string>,
): Promise<{ readonly title: string; readonly text: string } | null> {
  const data = [words_part(page), page_part(page), `## The reader\n${lines_of_the_reader}`];
  const answer = await ask(framed_question(ORDER, data.join('\n\n'), '{"the_user_said":'));
  if (!answer.trim()) throw new Error('The agent gave no answer about a stopped page');
  try {
    const next = json_answer(answer);
    if (!is_record(next) || next.drop !== false) return null;
    const [title, text, later_work] = [next.title, next.text, next.later_work].map((one) =>
      typeof one === 'string' ? one.trim() : '',
    );
    return title && text && later_work ? { title, text } : null;
  } catch {
    return null;
  }
}
