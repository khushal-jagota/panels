import { afterEach, describe, expect, it, vi } from "vitest";
import { move } from "../src/lib/motion/engine";
import { closeDialog, openDialog } from "../src/lib/motion/presence";
import { fold } from "../src/lib/motion/fold";
import { ease, EASE, TIMINGS, timingTokens } from "../src/lib/motion/timings";
// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8") as string;
const tokens = read("../../assets/tokens.css");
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

    const swift = read("../../ios/RegularStaff/Core/Theme/RegularStaffTiming.swift");
    const durations = [...swift.matchAll(/static let (\w+) = RegularStaffTiming\(duration: ([\d.]+)\)/g)];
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
    let plays: { frames: Keyframe[]; duration: number }[] = [];
    vi.stubGlobal("document", { timeline: { get currentTime() { return time; } } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const element = () => ({ animate: (frames: Keyframe[], options: KeyframeAnimationOptions) => {
      plays.push({ frames, duration: Number(options.duration) });
      return { finished: new Promise(() => undefined), cancel() {} };
    } } as unknown as Element);
    const y = (frame: Keyframe) => Number(/translate\([^,]+, ([-\d.e]+)px\)/.exec(String(frame.transform))![1]);

    const turned = element();
    move(turned, { y: 100 }, "move", { from: { y: 0 } });
    time = 100;
    const stood = 100 * ease(100 / 250);
    move(turned, { y: 0 }, "move");
    const back = plays[1].frames.map(y);
    expect(stood).toBeGreaterThan(50);
    expect(back[0]).toBeCloseTo(stood, 3);
    expect(back.at(-1)).toBe(0);
    for (let k = 1; k < back.length; k += 1) expect(back[k]).toBeLessThanOrEqual(back[k - 1]);

    time = 0;
    plays = [];
    const repeated = element();
    move(repeated, { y: 100 }, "move", { from: { y: 0 } });
    time = 100;
    move(repeated, { y: 100 }, "move");
    expect(plays[1].duration).toBeCloseTo(150, 6);
  });

  // A leaving dialog's buttons and Escape must not act again, or an update or a server move runs
  // twice.
  it("takes no input while a dialog leaves, and takes it again when the dialog turns back", async () => {
    vi.stubGlobal("document", { timeline: { currentTime: 0 } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    const dialog = Object.assign(new EventTarget(), {
      open: true, inert: false,
      showModal() { this.open = true; }, close() { this.open = false; },
      animate: () => ({ finished: new Promise(() => undefined), cancel() {} }),
    }) as unknown as HTMLDialogElement;
    const escape = () => { const event = new Event("cancel", { cancelable: true }); dialog.dispatchEvent(event); return event; };

    void closeDialog(dialog);
    // A browser runs a capture listener first at the target, but Node's EventTarget keeps
    // registration order.
    const cancels: Event[] = [];
    dialog.addEventListener("cancel", (event) => cancels.push(event));
    expect(dialog.inert).toBe(true);
    expect(escape().defaultPrevented).toBe(true);
    expect(cancels).toHaveLength(0);

    openDialog(dialog);
    expect(dialog.inert).toBe(false);
    escape();
    expect(cancels).toHaveLength(1);

    // A hidden window draws no frame, so the browser never ends the dialog's animation there.
    const timers: (() => void)[] = [];
    vi.stubGlobal("setTimeout", (callback: () => void) => timers.push(callback));
    vi.stubGlobal("document", { hidden: true, timeline: { currentTime: 0 } });
    void closeDialog(dialog);
    for (const callback of timers) callback();
    for (let k = 0; k < 5; k += 1) await null;
    expect(dialog.open).toBe(false);
  });

  // A card's rows can arrive after it opens, and a fold that measured only once stopped at the
  // placeholder's height and then jumped.
  it("follows content from the visible height at rest and while the fold opens", async () => {
    let time = 0;
    const plays: Keyframe[][] = [];
    vi.stubGlobal("document", { timeline: { get currentTime() { return time; } } });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
    const content = { scrollHeight: 218, offsetWidth: 400, getBoundingClientRect() { return { height: this.scrollHeight }; } };
    let finish!: () => void;
    let fitting = false;
    const node = { firstElementChild: content, querySelector: () => fitting ? content : null, animate: (frames: Keyframe[]) => {
      plays.push(frames);
      return { finished: new Promise<void>(resolve => { finish = resolve; }), cancel() {} };
    } } as unknown as HTMLElement;
    const height = (frame: Keyframe) => parseFloat(String(frame.height));

    const stage = fold({ ...node }, { open: true, contentKey: "first" });
    resized();
    expect(plays).toHaveLength(0);
    // A live page moves its own rows. The fold must remember where it ended without moving twice.
    fitting = true;
    content.scrollHeight = 260;
    resized();
    expect(plays).toHaveLength(0);
    fitting = false;
    content.scrollHeight = 116;
    await stage.update({ open: true, contentKey: "revision" });
    expect(height(plays[0][0])).toBe(260);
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
    expect(height(last[0])).toBeGreaterThan(0);
    expect(height(last[0])).toBeLessThan(116);
  });

  // Pages once had two movements, because the code that moved them had its own answer for each thing that it did
  // not know. A page moves in one file, and only three files change the address. A frame keeps its scrolls to
  // itself, so a new one must pass them on, or the swipe is dead over it.
  it("keeps timings and page moves inside their modules, with one movement for all pages", () => {
    const found: string[] = [];
    const MOVES_PAGES = /\/lib\/pageMove\/(?:pageSwipe|phonePages)\.ts$/;
    const CHANGES_ADDRESS = /\/lib\/pageMove\/(?:steps|visit|phoneHistory)\.ts$/;
    const HOLDS_A_FRAME = /\/(?:components\/(?:ManagedHtmlDocument|FileDocument|proposalCard\/SealedFrame|proposalCard\/PartValue)\.svelte|lib\/desktopPreview\.ts|lib\/chatPages\/smallPage\.ts)$/;
    const movement = /\bmove\s*\(\s*\w+\s*,\s*\{|\.animate\s*\(|\.style\.(?:transform|opacity)\s*=(?!=)|\b(?:in|out|transition):\w+/;
    const copies = /\b(?:copyPage|emptyPage)\s*\(|\bdataset\.pageSwipe\s*=(?!=)|\bcreateSwipeGesture\s*\(/;
    const viewTransition = /\bstartViewTransition\b|::view-transition|\bview-transition-name\b/;
    const pageStyle = /(?:\.(?:ticket-artifact|page-frame|page-copies|live-page-slot)(?![-\w])|\[data-(?:ticket-artifact|artifact-file|page-copy|page-swipe)[^\]]*\])[^{};,\s]*\s*(?:,[^{}]*)?\{[^{}]*\b(?:animation|transition)(?:-name|-property)?\s*:\s*(?!none)/;
    const address = /\blocation\s*\.\s*hash\s*=(?!=)|\bhistory!?\.(?:pushState|back|forward|go)\s*\(|\btraverseTo\s*\(/;
    const frame = /<iframe\b|createElement\(["']iframe["']\)/;
    const writes = /\blocation\s*\.\s*hash\s*=(?!=)|\bhistory!?\.(?:pushState|replaceState|back|forward|go|traverseTo)\s*\(|\bwindow\.location\.(?:replace|assign)\s*\(/;
    const entrance = /\bstartViewTransition\s*\(|\b(?:screen-enter|settings-page-in|page-arrives)\b|\.(?:destination-pane|settings-page|review-screen|board-workspace-right)\s*\{[^{}]*\banimation(?:-name)?\s*:\s*(?!none)/;
    const listens = /\baddEventListener\s*\(\s*["'](?:hashchange|popstate|currententrychange)["']|\bon(?:hashchange|popstate)\s*=/;
    const directive = /<[^>]*\b(?:destination-pane|settings-page|review-screen|board-workspace-right)\b[^>]*\s(?:in|out|transition):/;
    const bypass = /\.scrollTop\s*=(?!=)|\.scrollIntoView\(/;
    const pageRules = [writes, entrance, listens, directive];
    for (const [path, text] of Object.entries(sources)) {
      const where = path.replace(/^(\.\.\/)+/, "");
      const aboutPages = /\/lib\/page(?:Move|Swipe)\//.test(path);
      if (viewTransition.test(text) || pageStyle.test(text) || aboutPages && !MOVES_PAGES.test(path) && movement.test(text)) found.push(`${where} has a second way to move a page`);
      if (!MOVES_PAGES.test(path) && !/\/pageMove\/arrival\.ts$|\/pageSwipe\//.test(path) && copies.test(text)) found.push(`${where} has a second way to move a page`);
      if (aboutPages && !CHANGES_ADDRESS.test(path) && address.test(text)) found.push(`${where} changes the address`);
      if (!HOLDS_A_FRAME.test(path) && frame.test(text)) found.push(`${where} holds a frame that does not pass on its scrolls`);
      if (!path.includes("/lib/pageMove/") && pageRules.some((rule) => rule.test(text))) found.push(`${where} moves a page`);
      if (path.includes("/routes/") && bypass.test(text)) found.push(`${where} scrolls a page`);
      const at = (index: number) => `${where}:${text.slice(0, index).split("\n").length}`;
      for (const match of text.matchAll(/cubic-bezier\(|from ["']svelte\/easing["']/g)) found.push(`${at(match.index)} writes a curve`);
      for (const match of text.matchAll(/(transition|animation)(-duration|-delay|-timing-function)?\s*:[^;"}]*/g)) {
        const declaration = match[0];
        if (/infinite|--pulse-|--motion-loop/.test(declaration)) continue;
        if (/(^|[\s,:(])(?!(0m?s|1ms)\b)\d*\.?\d+m?s\b/.test(declaration.replace(/^[^:]*:/, " "))) found.push(`${at(match.index)} writes a duration`);
        if (/(^|[\s,])ease(-in|-out|-in-out)?\b/.test(declaration)) found.push(`${at(match.index)} writes a curve`);
      }
      for (const match of text.matchAll(/(?<![-\w])duration\s*:\s*[1-9]/g)) found.push(`${at(match.index)} writes a duration`);
    }
    expect(found).toEqual([]);
  });
});
