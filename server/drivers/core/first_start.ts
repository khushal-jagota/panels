/**
 * Codex and OpenCode make their database files at their first start. Two of them that do this at the
 * same time can fail: the reader of the models and the agent start together on a new machine. So the
 * first start of a program goes alone until it answers.
 */
/** A program that never answers must not hold the later starts. */
const ANSWER_LIMIT_MS = 60_000;
const first = new Map<string, Promise<void>>();
const answered = new Set<string>();

/** The caller says at the end if the program answered. Further calls of that do nothing. */
export async function enter_first_start(
  program: string,
  signal?: AbortSignal,
): Promise<(did_answer: boolean) => void> {
  for (let other = first.get(program); other !== undefined; other = first.get(program))
    await before_abort(other, signal);
  if (answered.has(program)) return () => {};
  const { promise, resolve } = Promise.withResolvers<void>();
  first.set(program, promise);
  const end = (did_answer: boolean) => {
    clearTimeout(limit);
    if (first.get(program) !== promise) return;
    if (did_answer) answered.add(program);
    first.delete(program);
    resolve();
  };
  const limit = setTimeout(end, ANSWER_LIMIT_MS, false);
  limit.unref();
  return end;
}
async function before_abort(wait: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return wait;
  signal.throwIfAborted();
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([wait, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
