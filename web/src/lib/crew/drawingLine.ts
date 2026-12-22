/** The line of drawings that wait. They run one after another, a few milliseconds at a time, so that
 *  the page can answer in between. */
import { SLICE_MS } from "./config";

/** `now`: a lit card waits for it. `soon`: a figure waits for it. `ahead`: nobody waits for it yet. */
export const URGENCY = { now: 0, soon: 1, ahead: 2 } as const;
export type Urgency = (typeof URGENCY)[keyof typeof URGENCY];
/** One place in the line. Its urgency can rise while it waits. */
export type Turn = { urgency: Urgency };
/** The work, in steps. Each `yield` is a place where the page can answer. */
export type Drawing = Generator<void, string>;

type Waiting = { turn: Turn; drawing: Drawing; done: (url: string) => void; failed: (error: unknown) => void };
const line: Waiting[] = [];
let soon = false, idle = false;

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
  if (document.hidden) keepDrawing();
  else run(performance.now() + Math.min(SLICE_MS, deadline?.timeRemaining() ?? SLICE_MS), true);
}
/** Work ahead takes only idle time, and only while the window shows. */
function keepDrawing(): void {
  const first = next();
  if (!first) return;
  if (first.turn.urgency < URGENCY.ahead) {
    if (!soon) { soon = true; setTimeout(() => { soon = false; run(performance.now() + SLICE_MS, false); }); }
  } else if (document.hidden) document.addEventListener("visibilitychange", keepDrawing, { once: true });
  else if (!idle) {
    idle = true;
    // Safari has no idle callback. There, a pause after each step leaves the page its time.
    if ("requestIdleCallback" in window) requestIdleCallback(runIdle); else setTimeout(runIdle, 30);
  }
}

export function draw(turn: Turn, drawing: Drawing): Promise<string> {
  return new Promise((done, failed) => {
    line.push({ turn, drawing, done, failed });
    keepDrawing();
  });
}
/** Somebody waits for this drawing now, so it moves up. */
export function hurry(turn: Turn, urgency: Urgency): void {
  if (urgency >= turn.urgency) return;
  turn.urgency = urgency;
  keepDrawing();
}
