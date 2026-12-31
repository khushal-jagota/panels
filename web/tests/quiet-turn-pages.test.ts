// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import ProjectedTranscript from "../src/components/conversation/view/ProjectedTranscript.svelte";
import { ThreadController } from "../src/components/conversation/viewport/threadController.svelte";
import type { ConversationViewItem, ConversationViewLens, ViewPageCursor } from "../src/lib/conversation/view/contracts";
import { ConversationViewReader } from "../src/lib/conversation/view/reader.svelte";
import { viewSnapshot } from "./support/conversation/view-fixture";

let snapshot: unknown;
vi.mock("../src/lib/liveSocket", async (original) => ({
  ...await original<typeof import("../src/lib/liveSocket")>(),
  // A reader that has its snapshot subscribes again after each page, and no news comes.
  subscribeLive: (feed: { params: Record<string, string> }, subscriber: { frame(event: string, data: unknown): void }) => {
    if (!feed.params.after) queueMicrotask(() => subscriber.frame("snapshot", snapshot));
    return () => {};
  },
}));
// A quiet run has almost no height, so its edge is always near the view.
class NearEdge {
  private stopped = false;
  constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() { queueMicrotask(() => { if (!this.stopped) this.seen([{ isIntersecting: true }]); }); }
  unobserve() {}
  disconnect() { this.stopped = true; }
}

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; vi.unstubAllGlobals(); });

async function open(lens: ConversationViewLens) {
  const base = viewSnapshot("c", lens, []);
  const cursor = (sequence: number): ViewPageCursor =>
    ({ projection_version: base.page.projection_version, lens, scope: { kind: "timeline", key: null }, order: { sequence, slot: 1 } });
  const pageBefore = (end: number) => {
    const items = Array.from({ length: 10 }, (_, n): ConversationViewItem => ({
      kind: "turn", key: `turn:e${end - 10 + n}`, order: { sequence: end - 10 + n, slot: 1 }, changed_through_sequence: 1000,
      settled: true, stopped: false, started_at_unix_milliseconds: 1, ending: "completed", duration_seconds: 60,
      tool_call_count: 0, folded_message_count: 0, latest_message_key: null, is_latest: false,
    }));
    return { ...base.page, items, older: end > 11 ? cursor(end - 10) : null, newer: null };
  };
  snapshot = { ...base, page: pageBefore(201), coverage: { through_sequence: 1000 } };
  const read = vi.fn(async (url: string) => Response.json(
    pageBefore((JSON.parse(new URL(url, "http://home").searchParams.get("cursor")!) as ViewPageCursor).order.sequence)));
  vi.stubGlobal("fetch", read);
  vi.stubGlobal("IntersectionObserver", NearEdge);
  const reader = new ConversationViewReader("c", lens, true);
  await reader.connect();
  reader.entryPhase = "complete";
  const app = mount(ProjectedTranscript, { target: document.body, props: {
    initialRows: Infinity, reader, controller: new ThreadController(() => lens === "focus"), models: [], ownSenderLabel: "owner",
  } });
  close = async () => { reader.close(); await unmount(app); };
  const settle = async () => {
    for (let quiet = 0, before = -1; quiet < 5; quiet = read.mock.calls.length === before ? quiet + 1 : 0) {
      before = read.mock.calls.length;
      await new Promise(resolve => setTimeout(resolve, 5));
      flushSync();
    }
    return read.mock.calls.length;
  };
  return { settle };
}

// Risk: a chat with a long run of quiet turns reads its whole history by itself.
it("reads three pages of quiet turns at once, and three more on request", async () => {
  for (const lens of ["focus", "team"] as const) {
    const { settle } = await open(lens);
    expect(await settle()).toBe(3);
    document.querySelector<HTMLButtonElement>("[data-conversation-history-gap] button")!.click();
    expect(await settle()).toBe(6);
    await close!();
    close = null;
  }
});
