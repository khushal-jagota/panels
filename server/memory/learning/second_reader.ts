/**
 * An agent writes the title and the text of a page itself, and a right quotation can stand below a
 * wrong text. So another model compares both. It does not know the reasons of the agent.
 */
import type { OwnWords } from './contracts.ts';
import { plain } from './exact_words.ts';
import { cut, framed_question, json_answer } from './json_question.ts';

export interface PageOfTheUser {
  readonly title: string;
  readonly text: string;
  /** The newest first. The message is null when nobody kept it. */
  readonly quoted: readonly { readonly words: string; readonly message: OwnWords | null }[];
}
const MAX_QUOTED = 20;
const MESSAGE_CHARACTERS = 3000;

const ORDER = `An agent wrote a page about what a User wants, from words of that User. Later work follows the page, so a page with a wrong meaning does harm. Compare the page with the words. The data has the words first, then the page.

1. Read only the words of the User, with the message that they stand in and what that message answers. Say what the User means, and about which thing. Read each "not". Two of them can make a yes. Irony means its opposite. A short answer, such as "That is how it must be", means what it answers. If two meanings are possible, or if you cannot see which thing the User means, it is not clear.
2. Then read the page. Is each wish, dislike or permission in its title and its text also in the words of the User?

"same" is one of these:
- "yes": the page says what the User means, about the same thing. The page can use other words, leave something out, say how the remark came up, or say that the User gave no reason. It can make a rule for later work of the same kind.
- "no": the page says the opposite, is about another thing, turns a permission or a mild view into a strict rule, or has a wish or a reason that the User did not say.
- "unclear": you cannot see what the User means, or the page does not name the thing that a short answer is about.

What the message answers is not the User's view. It only shows what the User talks about. If the words of the User do not agree with each other, the newer ones count.

Answer with JSON only: {"user_means":"one line","page_says":"one line","same":"yes|no|unclear"}`;

/** No clear yes is a no. Without any answer, the work fails and somebody asks again. */
export async function means_the_same(
  { title, text, quoted }: PageOfTheUser,
  ask: (text: string) => Promise<string>,
): Promise<boolean> {
  const remarks = quoted
    .slice(0, MAX_QUOTED)
    .map(({ words, message }, index) =>
      [
        `### ${index + 1}`,
        `The words of the User: ${JSON.stringify(words)}`,
        message
          ? `The whole message: ${JSON.stringify(around(plain(message.with_gaps ?? message.text), words))}`
          : 'The whole message is not kept.',
        message?.answers || 'Panels knows nothing that the message answers.',
      ].join('\n'),
    );
  const answer = await ask(
    framed_question(
      ORDER,
      `## The words of the User, the newest first\n${remarks.join('\n\n')}\n\n## The page\nTitle: ${JSON.stringify(title)}\nText: ${JSON.stringify(text)}`,
      '{"user_means":',
    ),
  );
  if (!answer.trim()) throw new Error('The second reader gave no answer');
  try {
    return json_answer(answer).same === 'yes';
  } catch {
    return false;
  }
}
/** The part of a long message that has the words in its middle. */
function around(message: string, words: string): string {
  if (message.length <= MESSAGE_CHARACTERS) return message;
  const at = message.indexOf(words.slice(0, 40));
  if (at < 0) return cut(message, MESSAGE_CHARACTERS);
  const from = Math.max(0, at - MESSAGE_CHARACTERS / 2);
  return `[…] ${message.slice(from, from + MESSAGE_CHARACTERS + words.length)} […]`;
}
