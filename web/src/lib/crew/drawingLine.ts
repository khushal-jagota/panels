import { IDLE_DEADLINE_MS, PAUSE_MS, SLICE_MS } from "./config";

/** `now`: a lit card waits for it. `soon`: a figure waits for it. `ahead`: nobody waits for it yet. */
export const URGENCY = { now: 0, soon: 1, ahead: 2 } as const;
export type Urgency = (typeof URGENCY)[keyof typeof URGENCY];
export type Turn = { urgency: Urgency };
/** Each `yield` is a place where the page can answer. */
export type Drawing = Generator<void, string>;

type Waiting = { turn: Turn; drawing: Drawing; done: (url: string) => void; failed: (error: unknown) => void };
const line: Waiting[] = [];
let soon = false, idle = false, neverIdle = false;

function next(): Waiting | undefined {
  return line.reduce<Waiting | undefined>((first, each) => !first || each.turn.urgency < first.turn.urgency ? each : first, undefined);
}
function run(until: number, ahead: boolean): void {
  for (let first = next(); first && (ahead || first.turn.urgency < URGENCY.ahead); first = next()) {
    try {
      const step = first.drawing.next();
      if (step.done) { line.splice(line.indexOf(first), 1); first.done(step.value); }
    } catch (error) { line.splice(line.indexOf(first), 1); first.failed(error); }
    if (performance.now() >= until) break;
  }
  keepDrawing();
}
function runIdle(deadline?: IdleDeadline): void {
  idle = false;
  neverIdle ||= deadline?.didTimeout ?? false;
  if (document.hidden) keepDrawing();
  else run(performance.now() + (neverIdle ? SLICE_MS : Math.min(SLICE_MS, deadline?.timeRemaining() ?? SLICE_MS)), true);
}
function keepDrawing(): void {
  const first = next();
  if (!first) { neverIdle = false; return; }
  if (first.turn.urgency < URGENCY.ahead) {
    if (!soon) { soon = true; setTimeout(() => { soon = false; run(performance.now() + SLICE_MS, false); }); }
  } else if (document.hidden) document.addEventListener("visibilitychange", keepDrawing, { once: true });
  else if (!idle) {
    idle = true;
    // Safari has no idle callback, and on a busy computer idle time never comes.
    if ("requestIdleCallback" in window && !neverIdle) requestIdleCallback(runIdle, { timeout: IDLE_DEADLINE_MS });
    else setTimeout(runIdle, PAUSE_MS);
  }
}

export function draw(turn: Turn, drawing: Drawing): Promise<string> {
  return new Promise((done, failed) => {
    line.push({ turn, drawing, done, failed });
    keepDrawing();
  });
}
export function hurry(turn: Turn, urgency: Urgency): void {
  if (urgency >= turn.urgency) return;
  turn.urgency = urgency;
  keepDrawing();
}
