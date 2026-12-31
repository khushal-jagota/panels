import type { ConnectionCardRowBody } from "./view/contracts";
export { cardAnswers, requestLines, visible } from "../../../../server/shared/connection_answers";

/** One line that says what a connection card asked and what came of it. */
export function connectionCardLine({ words }: ConnectionCardRowBody): string {
  return [words.title, words.settled ?? words.line].filter(Boolean).join(": ");
}
