/** The agent that writes how the User wants The Boss and the Managers to work with them. It uses no tool. */
import type { Database } from '../../core/database/contracts.ts';
import { read_presence } from '../../executor/home_presence_store.ts';
import { home_machine_id } from '../../machines/home.ts';
import { skill_text } from '../../skills/agent_text.ts';
import { read_skill_source } from '../../skills/data.ts';
import {
  edits_of_the_user,
  general_pages,
  newest_pages_that_fit,
  WHOSE_WORDS,
} from '../learning/guidance.ts';
import { json_answer, text_of } from '../learning/json_question.ts';
import type { OwnWordsOf } from '../learning/page_check.ts';
import type { LearnedPages } from '../learning/pages.ts';
import { clean_record } from '../secrets.ts';
import type { WorkingTextStore } from './store.ts';

const WORD_LIMIT = 50;
/** The second answer can have a few words more. */
const WORDS_OVER = 10;
/** What The Boss and the Managers read at each start. */
const KNOWN_SKILLS = ['panels', 'panels-manager', 'panels-chief-of-staff'];

export interface WorkingTextContext {
  readonly database: Database;
  readonly store: WorkingTextStore;
  readonly pages: LearnedPages;
  readonly own_words: OwnWordsOf;
  /** One question to the middle model. */
  ask(text: string): Promise<string>;
}
/** False when somebody changed the text while the model wrote. Then nothing is saved. */
export async function rewrite_working_text(context: WorkingTextContext): Promise<boolean> {
  const { database, store, pages, own_words, ask } = context;
  const seen = store.read();
  const found = newest_pages_that_fit(await general_pages(pages), own_words);
  if (!found.length && !seen.versions.length) return true;
  const { text: present, versions } = clean_record(seen);
  const edits = edits_of_the_user(
    versions.map((one) => ({
      ...one,
      problem: null,
      learned: one.text,
      instructions: '',
      review_questions: [],
    })),
  );
  const kept = edits.wrote.filter((line) => present.includes(line));
  const known = database.read((sql) => {
    const lease = read_presence(sql, home_machine_id(sql))?.lease;
    const staff = lease?.staff_command === true && !lease.admission_stopped;
    return KNOWN_SKILLS.map(
      (name) => `## The skill ${name}\n${skill_text(name, read_skill_source(sql, name), staff)}`,
    );
  });
  const question = `You write a short text about how a User wants agents to work with them. The Boss and each Manager get it. These agents plan and lead the work of others and talk with the User.

- At most ${WORD_LIMIT} words, in short plain sentences. Less is more. Often the right text is one sentence, or empty.
- Only four subjects: when to write to the User, how to write to them, which small choices in the work to make alone, and what to ask first. Leave out all else: how a product, a page or a picture looks, facts about the subject of the work, and what the User wants done.
- Keep the width of each page. A page says in its text if it counts for all work, for one kind of work or for one case. One case never becomes a rule here, and two cases together make no rule. Leave them out. If the User gave a reason that is wider than the case, that reason can be the point.
- Keep the doubt of each page. A rule stays a rule. A wish, a guess or an open question stays one: "The User leans to ...".
- Leave out an order for one time, and a day or a time for one thing. From "the report comes on Friday" comes nothing.
- **Never give a permission.** Leave out each rule that lets an agent do more by itself with money, accounts, sign-ins, access, secrets, releases, merges, deletion, checks, or messages and posts to other people, also if the User gave it for all work. Leave out also a wide rule that covers these, such as "do not ask me". Leave out also that an agent need not show or report something of these. Do not write a part of such a rule, a limit of it or an exception to it. A rule that makes an agent more careful can stay.
- The agents read the texts under "What they know" at each start. Leave out what stands there, also in other words, except where the User corrected an agent about it or wants something different. If nothing is left, the text is empty.
- Speak to the agent, and call the User "the User". Never write "I", "me" or "my" for them.
- Give a reason only if the User said this reason in the quoted words. Never make one.
- The User's own sentences stay word for word until the User says something newer. Do not bring back what the User removed.

${WHOSE_WORDS}

# The text now
${present || '(none yet)'}

## Sentences that the User wrote in it
${as_list(kept)}

## What the User removed
${as_list(edits.removed)}

# What they know
${known.join('\n\n')}

# The pages about the User
${found || 'none'}

# Your answer
Answer with JSON only: {"text":"...","reason":"one line: what changed and why"}`;

  const own_length = kept.join(' ').split(/\s+/).length;
  const wrong_with = ({ text }: Written, limit: number) => {
    const words = text.split(/\s+/).filter(Boolean).length;
    // What the User wrote in Settings stays in their own words.
    const learned = kept.reduce((rest, line) => rest.replace(line, ''), text);
    const lost = kept.filter((line) => !text.includes(line));
    const back = edits.removed.filter((line) => text.includes(line));
    return {
      form: [
        words > Math.max(limit, own_length)
          ? `The text has ${words} words, and ${limit} is the limit.`
          : '',
        /(^|[^\p{L}'’])(I|me|my|mine)(?![\p{L}])/u.test(learned)
          ? 'It says "I", "me" or "my" for the User. Write "the User".'
          : '',
      ].filter(Boolean),
      against_the_user: [
        lost.length ? `It leaves out what you wrote yourself: ${quoted(lost)}.` : '',
        back.length ? `It brings back what you removed: ${quoted(back)}.` : '',
      ].filter(Boolean),
    };
  };
  let written = read_written(await ask(question));
  let wrong = wrong_with(written, WORD_LIMIT);
  const problems = [...wrong.form, ...wrong.against_the_user];
  if (problems.length) {
    written = read_written(
      await ask(
        `${question}\n\n# Your last answer\n${JSON.stringify(written)}\n\nThis is wrong with it:\n${as_list(problems)}\nAnswer again with the whole JSON.`,
      ),
    );
    wrong = wrong_with(written, WORD_LIMIT + WORDS_OVER);
    if (wrong.form.length) throw new Error(wrong.form.join(' '));
  }
  const reason = wrong.against_the_user.join(' ') || written.reason;
  return store.save_learned(seen, { text: written.text, reason });
}
const quoted = (lines: readonly string[]) => lines.map((line) => `“${line}”`).join(', ');
const as_list = (lines: readonly string[]) => lines.map((line) => `- ${line}`).join('\n') || 'none';
interface Written {
  readonly text: string;
  readonly reason: string;
}
function read_written(answer: string): Written {
  const { text, reason } = json_answer(answer);
  if (typeof text !== 'string') throw new Error('The model gave no text');
  return { text: text.trim(), reason: text_of(reason) || 'What you said changed.' };
}
