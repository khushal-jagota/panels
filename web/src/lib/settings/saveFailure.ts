import { PlannerFetchError, serverRefused } from "../api";
import { errorMessage } from "../ui";

export const NO_CLEAR_ANSWER = "The server did not answer. The change can still be saved.";
export const CHANGED_ELSEWHERE = "Not saved · This changed somewhere else.";
const EDIT_IS_KEPT = "Your edit is still here. Cancel shows the saved version.";

/** The line under a control whose save failed. `refused` says that nothing changed. A `form` keeps
 *  the edit and has Cancel. */
export function saveFailureText(error: unknown, refused: string, place: "control" | "form" = "control"): string {
  const code = error instanceof PlannerFetchError ? error.code : null;
  if (code === "revision_conflict") return place === "form" ? `${CHANGED_ELSEWHERE} ${EDIT_IS_KEPT}` : CHANGED_ELSEWHERE;
  const detail = errorMessage(error);
  // This one is saved, and its text says what is left to do.
  if (code === "skill_save_incomplete") return detail;
  if (!serverRefused(error)) return NO_CLEAR_ANSWER;
  return detail === "request failed" ? refused : `${refused} ${detail}`;
}
