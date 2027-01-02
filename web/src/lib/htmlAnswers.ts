import { frameWord } from "./proposalCard/frameWords";
/** What a page of an agent says about its answers, and the words that go back to the agent. */
export type AnswerFields = [name: string, values: string[]][];
export type PageAnswers = {
  title: string;
  fields: AnswerFields;
  /** The state of the page before the person used it. */
  initial: AnswerFields;
  /** Tells one version of the questions from the next. */
  form: number;
  /** The fields that the person cannot see. */
  hidden: string[];
  /** The words that were last sent from this page in a chat. */
  sent?: string;
  /** The message box that these answers go with. A page of one message also names that message. */
  to?: { conversationId: string; sequence?: number };
};
/** The button of a question that a person pressed. Only our own script in the frame says it. */
export type AnswerPress = { name: string; value: string; words: string };
export type AnswersMessage = PageAnswers & {
  /** The page just opened and waits for the answers that were kept. */
  first: boolean;
  /** Which frame in a design it is. A page that stands alone has none. */
  part?: number;
};

const isFields = (value: unknown): value is AnswerFields => Array.isArray(value) && value.every((field) => Array.isArray(field)
  && typeof field[0] === "string" && Array.isArray(field[1]) && field[1].every((one) => typeof one === "string"));

/** The writer of a page can send any message. */
export function readAnswersMessage(data: unknown): AnswersMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const { first, title, fields, initial, form, hidden, part } = data as Record<string, unknown>;
  if (frameWord(data) !== "answers" || typeof title !== "string" || !isFields(fields) || !isFields(initial)
    || !Number.isInteger(form) || !Array.isArray(hidden) || !hidden.every((name) => typeof name === "string")) return null;
  return { first: first === true, title, fields, initial, form: form as number, hidden, ...(typeof part === "number" ? { part } : {}) };
}

const written = (values: readonly string[]) => values.map((value) => value.trim()).filter(Boolean);

/** The page writes its names, and a line break in one would add a line that reads as the person's own. */
const oneLine = (text: string) => text.replace(/[\s\u0085]+/g, " ").trim();
const indented = (text: string) => text.replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, "\n  ");

/** What goes from one page: its title, and each field with its words. A field that the person emptied says so. */
export type GoingAnswers = { title: string; answers: { name: string; words: string }[] };
/** Older drafts kept the page author's defaults alongside edits. */
export function submittedFields({ fields, initial }: PageAnswers): AnswerFields {
  const before = new Map(initial);
  return fields.filter(([name, values]) => {
    const original = before.get(name) ?? [];
    return JSON.stringify(values) !== JSON.stringify(original) && (written(values).length || written(original).length);
  });
}

export function goingAnswers(page: PageAnswers): GoingAnswers {
  const answers = submittedFields(page).map(([name, values]) => ({
    name: oneLine(name), words: written(values).join(", ") || "(empty)"
  }));
  return { title: oneLine(page.title), answers };
}

/** What goes to the agent after this press, or null when the page says another answer than its button.
 *  The button can show other words than its value, and then both go. */
export function pressedText(page: PageAnswers, { name, value, words }: AnswerPress): string | null {
  if (JSON.stringify(page.fields) !== JSON.stringify([[name, [value]]])) return null;
  const shown = oneLine(words);
  const isSame = !shown || shown.toLowerCase() === oneLine(value).toLowerCase();
  return answersText([isSame ? page : { ...page, fields: [[name, [`${shown} (${value})`]]] }]) || null;
}

export const answersChanged = ({ fields, initial }: PageAnswers): boolean => JSON.stringify(fields) !== JSON.stringify(initial);

export function answersText(pages: readonly PageAnswers[]): string {
  return pages.flatMap((page) => {
    const { title, answers } = goingAnswers(page);
    const lines = answers.map(({ name, words }) => `- ${name}: ${indented(words)}`);
    return lines.length ? `${title ? `Answers in “${title}”` : "Answers"}:\n${lines.join("\n")}` : [];
  }).join("\n\n");
}

/** The note of a decision with the answers under it. */
export const noteWithAnswers = (note: string, answers: string): string => [note.trim() ? note : "", answers].filter(Boolean).join("\n\n");

/** Recorded messages keep the same plain text the agent saw. Only a complete
 * answer block at the end of the User's message can stand as a tile. */
export function sentAnswers(text: string): { words: string; tiles: GoingAnswers[] } {
  const tiles: GoingAnswers[] = [];
  if (!text.includes("Answers")) return { words:text, tiles };
  const blocks = text.split("\n\n");
  while (blocks.length) {
    const [heading, ...lines] = blocks[blocks.length - 1].split("\n");
    const title = /^Answers(?: in “(.*)”)?:$/.exec(heading);
    if (!title || !lines.length) break;
    const answers: GoingAnswers["answers"] = [];
    for (const line of lines) {
      const field = /^- (.*?): (.*)$/.exec(line);
      if (field) answers.push({ name: field[1], words: field[2] });
      else if (line.startsWith("  ") && answers.length) answers[answers.length - 1].words += "\n" + line.slice(2);
      else return { words:blocks.join("\n\n"), tiles };
    }
    if (!answers.length) break;
    tiles.unshift({title:title[1] ?? "", answers});
    blocks.pop();
  }
  return {words:blocks.join("\n\n"), tiles};
}
