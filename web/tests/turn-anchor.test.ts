import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import TurnAnchor from "../src/components/conversation/TurnAnchor.svelte";
import { workedLines, workedSentence } from "../../server/shared/workedLine";
import workedLineCases from "../../server/shared/workedLine.cases.json";
import ToolCallRow from "../src/components/conversation/ToolCallRow.svelte";
import type { ToolCallRow as ToolCallRowType } from "../src/lib/conversation/transcript";

type CaseEntry = { finished_turn_seconds?: number | null; drawn?: string; draws_nothing?: string };
/** The thread as a client draws it: a line of words for each finished stretch, in its place. */
function drawnLines(thread: CaseEntry[]): string[] {
  const drawn = thread.flatMap((entry, index) => entry.draws_nothing ? [] : [{ entry, key: String(index) }]);
  const lines = workedLines(drawn.map(({ entry, key }) => entry.drawn ? null : { key, seconds: entry.finished_turn_seconds ?? null }));
  return drawn.flatMap(({ entry, key }) => {
    const line = lines.get(key);
    return entry.drawn ? [entry.drawn] : line ? [workedSentence(line.seconds, line.turns)] : [];
  });
}

describe("a finished turn's line", () => {
  it("shares one line between turns with nothing drawn between them, with the check before the words", () => {
    // Risk: the web and the iPhone app draw different lines for one conversation.
    for (const { name, thread, lines } of workedLineCases) expect(drawnLines(thread), name).toEqual(lines);
    const settled = render(TurnAnchor, { props: { durationSeconds: 420 } }).body;
    expect(settled).toContain('data-conversation-system-mark="check"');
    expect(settled).toContain("Worked for 7m");
  });
});

describe("a tool call row", () => {
  const base: ToolCallRowType = {
    key: "e1", kind: "tool_call", sequence: 1, createdAt: 1, toolCallId: "t1",
    title: "bash -lc 'rg -n \"rate|limit\" server/share'", toolKind: "execute",
    detail: "", startedDetail: "/w", cappedDetailSequence: null, status: "failed", progress: null
  };
  const draw = (row: ToolCallRowType) => render(ToolCallRow, {
    props: { row, conversationId: "c", openRows: new SvelteSet<string>(), wholeDetails: new SvelteMap<string, string>() }
  }).body;

  it("draws a search that found nothing as no matches, not as a failure", () => {
    const html = draw(base);
    expect(html).toContain("No matches");
    expect(html).not.toContain("Failed");
    expect(html).toContain('data-conversation-tool-outcome="no_matches"');
  });

  it("opens a call that printed nothing onto saying so", () => {
    const row = { ...base, title: "git rm web/a.ts", status: "completed" as const, detail: "" };
    const html = render(ToolCallRow, {
      props: { row, conversationId: "c", openRows: new SvelteSet<string>(["t1"]), wholeDetails: new SvelteMap<string, string>() }
    }).body;
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("data-conversation-tool-no-output");
    expect(html).toContain("No output.");
    expect(html).not.toContain("data-conversation-tool-output");
  });

  it("says a call still running in the present tense, with the ring in its icon's place", () => {
    const html = draw({ ...base, title: "npm test", status: "running", detail: null });
    expect(html).toContain("Running");
    expect(html).toContain("data-conversation-live-mark");
    expect(draw({ ...base, title: "npm test", status: "completed", detail: "ok" })).not.toContain("data-conversation-live-mark");
  });

  it("says a real failure in words, and opens it onto its output, its problem words marked, with copy", () => {
    const row = { ...base, title: "npm run check", detail: "src/a.ts:1 error TS2304\nExit code 1" };
    const closed = draw(row);
    expect(closed).toContain("Failed");
    expect(closed).toContain('aria-expanded="false"');
    const html = render(ToolCallRow, {
      props: { row, conversationId: "c", openRows: new SvelteSet<string>(["t1"]), wholeDetails: new SvelteMap<string, string>() }
    }).body;
    expect(html).toContain("Exit code 1");
    expect(html).toContain("data-conversation-item-copy");
    expect(html).toContain('class="c2-tool-problem');
    const passed = render(ToolCallRow, {
      props: { row: { ...row, status: "completed" as const, detail: "one\ntwo" }, conversationId: "c", openRows: new SvelteSet<string>(["t1"]), wholeDetails: new SvelteMap<string, string>() }
    }).body;
    expect(passed.replace(/<!--[^]*?-->/g, "")).toContain("one\ntwo");
    expect(passed).not.toContain("c2-tool-problem");
  });
});
