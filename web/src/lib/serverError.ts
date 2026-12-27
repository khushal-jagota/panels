/** Agents read these server sentences through the `panels` command, so a screen says them in its own words. */
const SCREEN_SENTENCES: readonly (readonly [RegExp, string])[] = [
  [/^This Worker conversation was restarted$/, "This task’s conversation was restarted"],
  [/^Choose The Boss or another Manager for the Workers\.$/, "Choose The Boss or another Manager for the tasks."],
  [/^Worker (".*" is damaged and cannot move\.)/s, "Task $1"],
  [/^The Manager's Workers changed,/, "The Manager’s tasks changed,"],
];
function onScreen(message: string): string {
  return SCREEN_SENTENCES.reduce((text, [server, screen]) => text.replace(server, screen), message);
}

/** Keep the structured refusal for callers that act on its code. Never show proxy HTML. */
export function serverError(raw: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const words = raw.trim();
    return { message: words && !/^[<{["]/.test(words) ? words : null, error: null, plain: true };
  }
  const answer = parsed as { detail?: unknown; error?: { message?: unknown; code?: unknown; detail?: unknown } } | null;
  const error = answer?.error && typeof answer.error === "object" ? answer.error : null;
  const message = [error?.message, answer?.detail].find((text): text is string => typeof text === "string" && !!text.trim());
  return { message: message === undefined ? null : onScreen(message), error, plain: false };
}
