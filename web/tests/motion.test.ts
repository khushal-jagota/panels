import { afterEach, describe, expect, it, vi } from "vitest";
import { move } from "../src/lib/motion/engine";
import { closeDialog, openDialog } from "../src/lib/motion/presence";
import { fold } from "../src/lib/motion/fold";
import { EASE, TIMINGS, timingTokens } from "../src/lib/motion/timings";
// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8") as string;
const tokens = read("../../assets/tokens.css");
// Every file that can style or animate the app. The motion module is the one owner.
const sources: Record<string, string> = Object.fromEntries([
  ...Object.keys(import.meta.glob(["../src/**/*.{svelte,ts,css}", "!../src/**/*.test.ts", "!../src/lib/motion/**", "!../src/lib/stage/seams.ts"])),
  "../../assets/app.css",
].map((path) => [path, read(path)]));

afterEach(() => vi.unstubAllGlobals());

describe("the motion module", () => {
  it("keeps CSS and iPhone timings in sync with timings.ts", () => {
    const lines = tokens.split("\n");
    const begin = lines.findIndex((line) => line.includes("timings: begin"));
    const block = lines.slice(begin + 1, lines.findIndex((line) => line.includes("timings: end"))).join("\n");
    expect(begin).toBeGreaterThan(0);
    expect(block, "Run node web/scripts/write-timing-tokens.ts").toBe(timingTokens());

    const swift = read("../../ios/Panels/Core/Theme/PanelsTiming.swift");
    const durations = [...swift.matchAll(/static let (\w+) = PanelsTiming\(duration: ([\d.]+)\)/g)];
    expect(Object.fromEntries(durations.map(([, name, seconds]) => [name, { duration: Number(seconds) }]))).toEqual(TIMINGS);
    expect(EASE).toBe("cubic-bezier(0, 0, 0.58, 1)");
    expect(swift).toContain(".easeOut(duration: duration)");
    expect(swift).toContain("curve: .easeOut");
    expect(swift).toContain("UnitCurve.easeOut.value");
  });

  // A move that turns around halfway starts from where the thing is, so it does not jump, and
  // it does not keep its old speed, so it never swings past its new target. The sidebar's header
  // places every part again on each layout, most with the target they already move to: a repeated
  // target must not start the curve again, or the move stutters.
  it("turns a move around from its place without passing its target, and keeps a move whose target repeats", () => {
    let time = 0;
    let plays: { frames: Keyframe[]; duration: number; animation: { startTime?: number } }[] = [];
    vi.stubGlobal("document", { timeline: { get currentTime() { return time; } } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    let nextFrame = () => {};
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { nextFrame = callback; });
    const element = () => ({ animate: (frames: Keyframe[], options: KeyframeAnimationOptions) => {
      const animation: { startTime?: number; finished: Promise<unknown>; cancel: () => void } = { finished: new Promise(() => undefined), cancel() {} };
      plays.push({ frames, duration: Number(options.duration), animation });
      return animation;
    } } as unknown as Element);
    const y = (frame: Keyframe) => Number(/translate\([^,]+, ([-\d.e]+)px\)/.exec(String(frame.transform))![1]);

    const turned = element();
    move(turned, { y: 100 }, "move", { from: { y: 0 } });
    time = 100;
    const at = (ms: number) => y(plays[0].frames[Math.round((plays[0].frames.length - 1) * ms / 250)]);
    move(turned, { y: 0 }, "move");
    expect(at(100)).toBeGreaterThan(50);
    expect(y(plays[1].frames[0])).toBeCloseTo(at(100), 3);
    // The page needs 100 ms to draw its change. The first curve stays on screen in that time,
    // and the way back then starts from where it is on the next frame, and takes its full time.
    nextFrame();
    time = 200;
    nextFrame();
    const back = plays.at(-1)!.frames.map(y);
    expect(back[0]).toBeCloseTo(at(200 + 1000 / 60), 3);
    expect(back[0]).toBeGreaterThan(at(100));
    expect(plays.at(-1)!.duration).toBeCloseTo(250, 6);
    expect(back.at(-1)).toBe(0);
    for (let k = 1; k < back.length; k += 1) expect(back[k]).toBeLessThanOrEqual(back[k - 1]);

    // The page draws a height itself, so a height stands still in that time. The time is taken off
    // its clock, also when the first frame after the work still carries an old time.
    time = 0;
    const drawn = element();
    move(drawn, { height: 100 }, "move", { from: { height: 0 } });
    time = 100;
    move(drawn, { height: 0 }, "move");
    time = 110;
    nextFrame();
    time = 200;
    nextFrame();
    expect(time - plays.at(-1)!.animation.startTime!).toBeCloseTo(10 + 1000 / 60, 6);

    time = 0;
    plays = [];
    const repeated = element();
    move(repeated, { y: 100 }, "move", { from: { y: 0 } });
    time = 100;
    move(repeated, { y: 100 }, "move");
    expect(plays[1].duration).toBeCloseTo(150, 6);
  });

  // A dialog stays on screen while it leaves. Its buttons and Escape must not act again in that
  // time, or an update or a server move runs twice. Opened again, it takes input at once.
  it("takes no input while a dialog leaves, and takes it again when the dialog turns back", () => {
    vi.stubGlobal("document", { timeline: { currentTime: 0 } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const dialog = Object.assign(new EventTarget(), {
      open: true, inert: false,
      showModal() { this.open = true; }, close() { this.open = false; },
      animate: () => ({ finished: new Promise(() => undefined), cancel() {} }),
    }) as unknown as HTMLDialogElement;
    const escape = () => { const event = new Event("cancel", { cancelable: true }); dialog.dispatchEvent(event); return event; };

    void closeDialog(dialog);
    // A browser runs the guard's capture listener first at the target. Node's EventTarget keeps
    // the order of registration, so the dialog's own listener comes second here.
    const cancels: Event[] = [];
    dialog.addEventListener("cancel", (event) => cancels.push(event));
    expect(dialog.inert).toBe(true);
    expect(escape().defaultPrevented).toBe(true);
    expect(cancels).toHaveLength(0);

    openDialog(dialog);
    expect(dialog.inert).toBe(false);
    escape();
    expect(cancels).toHaveLength(1);
  });

  // A card opens to its content, but its rows can arrive after it opened, behind a placeholder.
  // A fold that measured only once stopped at the placeholder's height and then jumped (seen by
  // the owner on a Manager page's Needs User review card).
  it("follows content from the visible height at rest and while the fold opens", async () => {
    let time = 0;
    const plays: Keyframe[][] = [];
    vi.stubGlobal("document", { timeline: { get currentTime() { return time; } } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("requestAnimationFrame", () => 0);
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
    const content = { scrollHeight: 218, offsetWidth: 400, getBoundingClientRect() { return { height: this.scrollHeight }; } };
    let finish!: () => void;
    const node = { firstElementChild: content, animate: (frames: Keyframe[]) => {
      plays.push(frames);
      return { finished: new Promise<void>(resolve => { finish = resolve; }), cancel() {} };
    } } as unknown as HTMLElement;
    const height = (frame: Keyframe) => parseFloat(String(frame.height));

    // A Ticket starts open. Its proposal changes before the observer runs again.
    const stage = fold({ ...node }, { open: true, contentKey: "first" });
    resized();
    expect(plays).toHaveLength(0);
    content.scrollHeight = 116;
    await stage.update({ open: true, contentKey: "revision" });
    expect(height(plays[0][0])).toBe(218);
    expect(height(plays[0].at(-1)!)).toBeCloseTo(116, 0);
    finish();
    await Promise.resolve();

    // Approval removes the proposal before the fold closes.
    content.scrollHeight = 0;
    await stage.update({ open: false, contentKey: null });
    expect(height(plays.at(-1)![0])).toBe(116);
    expect(height(plays.at(-1)!.at(-1)!)).toBeCloseTo(0, 0);
    stage.destroy();

    content.scrollHeight = 116;
    const action = fold(node, { open: false });
    await action.update({ open: true });
    time = 80;
    content.scrollHeight = 490;
    resized();

    const last = plays.at(-1)!;
    expect(height(last.at(-1)!)).toBeCloseTo(490, 0);
    // It goes on from where the opening move stood, not from the top or from the placeholder.
    expect(height(last[0])).toBeGreaterThan(0);
    expect(height(last[0])).toBeLessThan(116);
  });

  // Callers name a timing and never a duration or a curve. One written anywhere else is a
  // second owner of motion, so this refuses one. Loops (spinners, the caret) and the pulse are
  // not moves, and keep their own tokens. The pulse's curve lives with the pulse, in seams.ts.
  it("refuses a timing written outside the motion module", () => {
    const found: string[] = [];
    for (const [path, text] of Object.entries(sources)) {
      const where = path.replace(/^(\.\.\/)+/, "");
      const at = (index: number) => `${where}:${text.slice(0, index).split("\n").length}`;
      for (const match of text.matchAll(/cubic-bezier\(|from ["']svelte\/easing["']/g)) found.push(`${at(match.index)} writes a curve`);
      // A declaration can run over several lines, so it is read whole.
      for (const match of text.matchAll(/(transition|animation)(-duration|-delay|-timing-function)?\s*:[^;"}]*/g)) {
        const declaration = match[0];
        if (/infinite|--pulse-|--motion-loop/.test(declaration)) continue;
        if (/(^|[\s,:(])(?!(0m?s|1ms)\b)\d*\.?\d+m?s\b/.test(declaration.replace(/^[^:]*:/, " "))) found.push(`${at(match.index)} writes a duration`);
        if (/(^|[\s,])ease(-in|-out|-in-out)?\b/.test(declaration)) found.push(`${at(match.index)} writes a curve`);
      }
      // A script's own duration, as in `animate(frames, { duration: 300 })`.
      for (const match of text.matchAll(/(?<![-\w])duration\s*:\s*[1-9]/g)) found.push(`${at(match.index)} writes a duration`);
    }
    expect(found).toEqual([]);
  });
});
