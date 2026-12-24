/** What a page of an agent says about its answers, and the words that go back to the agent. */
export type AnswerFields = [name: string, values: string[]][];
export type PageAnswers = {
  title: string;
  fields: AnswerFields;
  /** The state of the page before the person used it. */
  initial: AnswerFields;
  /** The words that were last sent from this page in a chat. */
  sent?: string;
};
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
  const { panels, first, title, fields, initial, part } = data as Record<string, unknown>;
  if (panels !== "answers" || typeof title !== "string" || !isFields(fields) || !isFields(initial)) return null;
  return { first: first === true, title, fields, initial, ...(typeof part === "number" ? { part } : {}) };
}

const written = (values: readonly string[]) => values.map((value) => value.trim()).filter(Boolean);

/** One line for each answer. A field that the person emptied says so. */
export function answerLines({ fields, initial }: PageAnswers): string[] {
  const before = new Map(initial);
  return fields.flatMap(([name, values]) => {
    const words = written(values);
    if (!words.length && !written(before.get(name) ?? []).length) return [];
    return `- ${name}: ${words.join(", ").replaceAll("\n", "\n  ") || "(empty)"}`;
  });
}

export const answersChanged = ({ fields, initial }: PageAnswers): boolean => JSON.stringify(fields) !== JSON.stringify(initial);

export function answersText(pages: readonly PageAnswers[]): string {
  return pages.flatMap((page) => {
    const lines = answerLines(page);
    return lines.length ? `${page.title ? `Answers in “${page.title}”` : "Answers"}:\n${lines.join("\n")}` : [];
  }).join("\n\n");
}

/** The note of a decision with the answers under it. */
export const noteWithAnswers = (note: string, answers: string): string => [note.trim() ? note : "", answers].filter(Boolean).join("\n\n");
/** The note alone, for a decision that came back while the page still holds the same answers. */
export const noteWithoutAnswers = (message: string, answers: string): string =>
  answers && message.endsWith(answers) ? message.slice(0, -answers.length).trimEnd() : message;
