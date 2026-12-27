/**
 * The second reader is strict, so it also stops pages that are nearly right. An agent then writes
 * the page one more time. It sees no more than the reader saw, and it can also drop the page.
 */
import { is_record } from '../../core/records.ts';
import { framed_question, json_answer } from './json_question.ts';
import { page_part, words_part, type PageOfTheUser } from './second_reader.ts';

const ORDER = `An agent wrote a page about what a User wants, from words of that User. Later work follows the page, so a page with a wrong meaning does harm. A reader stopped this page, because it did not clearly say what the User means. Write the page again, or drop it. The data has the words of the User, then the page, then two lines of the reader: what the User means, and what the page says.

Only the words of the User count. What a message answers shows what the User talks about, and it is never the User's view. The two lines of the reader show where to look. They are not the words of the User, and they can be wrong, so take nothing from them.

1. Read the words of the User. Read each "not". Irony means its opposite. A short answer means what it answers.
2. Go through the title and the text of the page. For each part, find the words of the User that say it.
- Take out each wish, rule, reason and detail that the User did not say, also when an agent said it.
- A guess stays a guess, and a mild view stays mild. "Perhaps", "probably", "presumably" and "I think" must not become a fixed rule.
- A question of the User is no wish. A step for one case is no rule for all cases. Take out what rests only on them.
- If a part is right already, say it in words that are nearer to the words of the User.
3. The new page must not be wider than the old one, and it must not name a thing that the old one does not name. Add nothing.

Drop the page in each of these cases:
- You cannot see what the User means, or which thing they talk about.
- Nothing is left that tells an agent what to do in later work, or so little that it is true of everybody, such as "The User wants good texts".
- You would have to guess.
A dropped page is no loss. Do not write one only to have a page.

Answer with JSON only: {"the_user_said":"the words that the new page rests on, letter by letter, or nothing","drop":true or false,"title":"the new title, or empty","text":"the new text, or empty"}`;

/** Null when the agent drops the page. An answer that nobody can read drops it too. */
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
    const [title, text] = [next.title, next.text].map((one) =>
      typeof one === 'string' ? one.trim() : '',
    );
    return title && text ? { title, text } : null;
  } catch {
    return null;
  }
}
