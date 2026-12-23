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
  return { message: message ?? null, error, plain: false };
}
