import type { PageAction } from "../../../../server/shared/pages";
import { requestLines } from "../conversation/connectionCard";

/** All that a press sends, as lines to read, with the answer in its place. */
export function sentLines({ do: { kind, ticket, text, ...step }, label }: PageAction, answer: string): Array<{ name: string; value: string }> {
  const all = {
    // The home adds the name of the button to a message.
    ...(kind === "send_message" ? { message: `${text}\n\n(Button: ${label})` } : { text }),
    ...(ticket as object | undefined),
    ...step,
  };
  return requestLines(JSON.stringify(all, (_name, value) => (typeof value === "string" ? value.replaceAll("{answer}", () => answer || "…") : value)));
}
