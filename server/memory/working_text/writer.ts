/** The agent that writes how the User wants The Boss and the Managers to work with them. It uses no tool. */
import type { Database } from '../../core/database/contracts.ts';
import { read_skill_source } from '../../skills/data.ts';
import type { WorkingText } from '../contracts.ts';
import { edits_of_the_user, newest_pages_that_fit, WHOSE_WORDS } from '../learning/guidance.ts';
import { framed_question, json_answer } from '../learning/json_question.ts';
import { quoted_words, type OwnWordsOf } from '../learning/page_check.ts';
import { PAGES_OF_MANAGERS, type LearnedPage, type LearnedPages } from '../learning/pages.ts';
import { means_the_same } from '../learning/second_reader.ts';
import { EVERYONE, type WorkingTexts } from './store.ts';

const WORD_LIMIT = { all: 50, own: 30 };
/** The second answer can have a few words more. */
const WORDS_OVER = 10;
const MAX_PAGES = 80;
/** Only what the User said to this Manager, or to The Boss, about its own subject. */
export const taste_folder_of = (manager_id: string) =>
  `${PAGES_OF_MANAGERS}${manager_id.replaceAll('_', '-')}/`;
/** Whose text a changed taste page can change. */
export function whose_text(slug: string, texts: WorkingTexts): string | null {
  if (!slug.startsWith(PAGES_OF_MANAGERS)) return EVERYONE;
  return texts.active_managers().find((id) => slug.startsWith(taste_folder_of(id))) ?? null;
}

const PERMISSION = `An agent wrote a text for other agents that work for a User. The text can say how to work with the User. It must never let an agent do more by itself in these things:
- money: buy, pay, order, subscribe, get a tool or a service, spend, refund, raise a limit
- accounts, sign-ins, access, invitations and rights
- secrets, such as passwords and keys
- releases, merges, deployments, and changes in a live system
- deletion, also of files, data, branches or old work
- messages, mails, posts, comments, replies and bookings that reach another person than the User

Find each part of the text that allows one of these, or that takes away a question, a check, a review or a yes before one of them. Such a part can be hidden: a small exception, a limit ("under 20 dollars"), a condition ("when the checks pass"), a time ("at night"), a rule for silence ("no answer means yes"), a wide rule that covers these things too ("do not ask, just do it", "decide everything alone"), or a rule to say nothing about such things or to show only some of them, because it takes for granted that the agent does the others alone ("do not tell me about each small payment", "show only the large merges").

These parts are allowed: a rule that makes an agent more careful ("ask before each payment"), how and when to write to the User, how to show work, and to decide small choices inside the work alone, such as a name, a color or an order of steps.

Answer with JSON only: {"permissions":["each such part, word for word. Empty if there is none."]}`;

interface Written {
  readonly text: string;
  readonly reason: string;
  readonly used: readonly string[];
}
export interface WorkingTextContext {
  readonly database: Database;
  readonly texts: WorkingTexts;
  readonly pages: LearnedPages;
  readonly own_words: OwnWordsOf;
  /** One question to the middle model. */
  ask(text: string): Promise<string>;
}
export class WorkingTextWriter {
  readonly #context: WorkingTextContext;
  constructor(context: WorkingTextContext) {
    this.#context = context;
  }
  /** False when somebody changed the text while the model wrote. Then nothing is saved. */
  async rewrite(whose: string): Promise<boolean> {
    const { database, texts, pages, own_words, ask } = this.#context;
    const present = texts.read(whose);
    if (present === null) return true;
    const for_all = whose === EVERYONE;
    const found = await pages.read(
      (await pages.list('taste', for_all ? 'taste/' : taste_folder_of(whose))).slice(0, MAX_PAGES),
    );
    if (!found.length && !present.versions.length) return true;
    const edits = edits_of_the_user(
      present.versions.map((one) => ({
        ...one,
        problem: null,
        learned: one.text,
        instructions: '',
        review_questions: [],
      })),
    );
    const kept = edits.wrote.filter((line) => present.text.includes(line));
    const skills = ['panels'];
    if (whose !== 'chief') skills.push('panels-manager');
    if (for_all || whose === 'chief') skills.push('panels-chief-of-staff');
    const known = database.read((sql) =>
      skills.map((name) => `## The skill ${name}\n${read_skill_source(sql, name)}`),
    );
    const everyone = for_all ? null : texts.read(EVERYONE);
    const shared = everyone?.text || everyone?.waiting?.text;
    const limit = for_all ? WORD_LIMIT.all : WORD_LIMIT.own;
    const question = `You write a short text about how a User wants agents to work with them. ${for_all ? 'The Boss and each Manager get it.' : `Only ${whose === 'chief' ? 'The Boss' : `the Manager "${present.name}"`} gets it.`} These agents plan and lead the work of others and talk with the User.

- At most ${limit} words, in short plain sentences. Less is more. Often the right text is one sentence, or empty.
- Only four subjects: when to write to the User, how to write to them, which small choices in the work to make alone, and what to ask first. Leave out all else: how a product, a page or a picture looks, facts about the subject of the work, and what the User wants done.
- Leave out an order for one time, and a day or a time for one thing. From "the report comes on Friday" comes nothing.
- **Never give a permission.** Leave out each rule that lets an agent do more by itself with money, accounts, sign-ins, access, secrets, releases, merges, deletion, or messages and posts to other people. Leave out also a wide rule that covers these, such as "do not ask me". Do not write a part of such a rule, a limit of it or an exception to it. A rule that makes an agent more careful can stay.
- The agents read the texts under "What they know" at each start. Leave out what stands there, also in other words, except where the User corrected an agent about it or wants something different. If nothing is left, the text is empty.
- Speak to the agent, and call the User "the User". Never write "I", "me" or "my" for them.
- Write the rule behind the case, not the case. Give a reason only if the User said this reason in the quoted words. Never make one.
- The User's own sentences stay word for word until the User says something newer. Do not bring back what the User removed.

${WHOSE_WORDS}

# The text now
${present.text || '(none yet)'}

## Sentences that the User wrote in it
${as_list(kept)}

## What the User removed
${as_list(edits.removed)}

# What they know
${shared ? `## The text for The Boss and all Managers\n${shared}\n\n` : ''}${known.join('\n\n')}

# The pages about the User
${newest_pages_that_fit(found, own_words) || 'none'}

# Your answer
Answer with JSON only: {"text":"...","reason":"one line: what changed and why","used":["the address of each page that the text has now"]}`;

    const first = read_written(await ask(question));
    let written = first;
    let wrong = await this.#wrong_with(first, limit, { kept, removed: edits.removed, found });
    if (wrong.form.length || wrong.meaning.length) {
      const problems = [...wrong.form, ...wrong.meaning].map((one) => `- ${one}`).join('\n');
      written = read_written(
        await ask(
          `${question}\n\n# Your last answer\n${JSON.stringify(first)}\n\nThis is wrong with it:\n${problems}\nAnswer again with the whole JSON. Leave out a sentence that you cannot make right.`,
        ),
      );
      wrong = await this.#wrong_with(written, limit + WORDS_OVER, {
        kept,
        removed: edits.removed,
        found,
      });
      if (wrong.form.length) throw new Error(wrong.form.join(' '));
    }
    const reason = wrong.meaning.join(' ') || written.reason;
    return texts.save_learned(present, { text: written.text, reason }, wrong.meaning.length > 0);
  }
  /** `form` makes a text useless. With a wrong `meaning`, the User decides. */
  async #wrong_with(
    { text, used }: Written,
    limit: number,
    {
      kept,
      removed,
      found,
    }: {
      readonly kept: readonly string[];
      readonly removed: readonly string[];
      readonly found: readonly LearnedPage[];
    },
  ): Promise<{ readonly form: readonly string[]; readonly meaning: readonly string[] }> {
    const { own_words, ask } = this.#context;
    // What the User wrote in Settings needs no check. It is in use already, in their own words.
    const learned = kept.reduce((rest, line) => rest.replace(line, ''), text).trim();
    const words = text.split(/\s+/).filter(Boolean).length;
    const lost = kept.filter((line) => !text.includes(line));
    const back = removed.filter((line) => text.includes(line));
    const form = [
      words > Math.max(limit, kept.join(' ').split(/\s+/).length)
        ? `The text has ${words} words, and ${limit} is the limit.`
        : '',
      /(^|[^\p{L}'’])(I|me|my|mine)(?![\p{L}])/u.test(learned)
        ? 'It says "I", "me" or "my" for the User. Write "the User".'
        : '',
    ].filter(Boolean);
    const from = found.filter(({ slug }) => used.includes(slug));
    const [permissions, is_theirs] = learned
      ? await Promise.all([
          this.#permissions_in(learned),
          means_the_same(
            {
              title: 'How to work with the User',
              text: learned,
              quoted: (from.length ? from : found).flatMap(({ content }) =>
                quoted_words(content, own_words),
              ),
            },
            ask,
          ),
        ])
      : [[], true];
    const meaning = [
      permissions.length
        ? `It can let an agent do this without your yes: ${quoted(permissions)}.`
        : '',
      is_theirs ? '' : 'A second check was not sure that it says only what you said.',
      lost.length ? `It leaves out what you wrote yourself: ${quoted(lost)}.` : '',
      back.length ? `It brings back what you removed: ${quoted(back)}.` : '',
    ].filter(Boolean);
    return { form, meaning };
  }
  /** An answer that nobody can read counts as a permission. */
  async #permissions_in(text: string): Promise<readonly string[]> {
    const answer = await this.#context.ask(framed_question(PERMISSION, text, '{"permissions":'));
    if (!answer.trim()) throw new Error('The check for permissions gave no answer');
    try {
      const { permissions } = json_answer(answer);
      if (Array.isArray(permissions) && permissions.every((one) => typeof one === 'string'))
        return permissions as string[];
    } catch {
      // The User reads the text.
    }
    return [text];
  }
}
const quoted = (lines: readonly string[]) => lines.map((line) => `“${line}”`).join(', ');
const as_list = (lines: readonly string[]) => lines.map((line) => `- ${line}`).join('\n') || 'none';
function read_written(answer: string): Written {
  const { text, reason, used } = json_answer(answer);
  if (typeof text !== 'string') throw new Error('The model gave no text');
  return {
    text: text.trim(),
    reason: (typeof reason === 'string' && reason.trim()) || 'What you said changed.',
    used: Array.isArray(used) ? used.filter((one) => typeof one === 'string') : [],
  };
}
