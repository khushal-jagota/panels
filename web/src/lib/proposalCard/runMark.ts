/** Remember which HTML runs now. In Safari, HTML with an endless loop stops the whole page, and
 *  then its mark stays. The next time, the card opens with that HTML off. The same HTML can run in
 *  more than one window, so each window has a mark and a lock of the same name. The browser ends
 *  the lock with the window. */
const start = (id: string) => `panels.running-html.${id}#`;

/** The marks of windows that ended without a goodbye. */
async function stoppedMarks(id: string): Promise<string[]> {
  try {
    const marks = Object.keys(localStorage).filter((key) => key.startsWith(start(id)));
    if (!marks.length) return [];
    const { held = [], pending = [] } = (await navigator.locks?.query()) ?? {};
    const live = new Set([...held, ...pending].map((lock) => lock.name));
    return marks.filter((mark) => !live.has(mark));
  } catch { return []; /* Without storage there is no memory of it. */ }
}
export async function stoppedThePage(id: string): Promise<boolean> {
  return (await stoppedMarks(id)).length > 0;
}

/** Mark the HTML while it is on the screen. Returns the way to stop. */
export function markRunning(id: string): () => void {
  const mark = start(id) + Math.random().toString(36).slice(2);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks?.request(mark, () => held).catch(() => undefined);
  // It runs again, so what happened before no longer counts.
  void stoppedMarks(id).then((marks) => marks.forEach((old) => localStorage.removeItem(old)));
  const write = (running: boolean) => {
    try {
      if (running) localStorage.setItem(mark, "1");
      else localStorage.removeItem(mark);
    } catch { /* Without storage there is no memory of it. */ }
  };
  const follow = () => write(document.visibilityState === "visible");
  const leave = () => write(false);
  follow();
  document.addEventListener("visibilitychange", follow);
  window.addEventListener("pagehide", leave);
  return () => {
    document.removeEventListener("visibilitychange", follow);
    window.removeEventListener("pagehide", leave);
    leave();
    release();
  };
}
