import { PlannerFetchError } from "../api";
import { errorMessage } from "../ui";

/** The server writes its refusals for a person. A fault without such words says only what it means for them. */
export function connectionProblem(error: unknown): string {
  if (!(error instanceof PlannerFetchError)) return "Regular Staff could not do this. Try again.";
  if (error.code === "network") return "Regular Staff cannot reach the server. Check the connection and try again.";
  const { status } = error;
  const written = error.code !== "bad_json" && (error.isPlannerError || error.code === "timeout" || (status !== undefined && (status < 500 || status === 503) && !error.message.startsWith("HTTP ")));
  return written ? errorMessage(error) : "Regular Staff could not do this. Try again.";
}
