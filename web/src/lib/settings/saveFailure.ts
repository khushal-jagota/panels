import { serverRefused } from "../api";
import { errorMessage } from "../ui";

export const NO_CLEAR_ANSWER = "The server did not answer. The change can still be saved.";

/** The line under a control whose save failed. `refused` says that nothing changed. */
export function saveFailureText(error: unknown, refused: string): string {
  if (!serverRefused(error)) return NO_CLEAR_ANSWER;
  const detail = errorMessage(error);
  return detail === "request failed" ? refused : `${refused} ${detail}`;
}
