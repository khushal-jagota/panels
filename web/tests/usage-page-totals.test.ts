// @vitest-environment happy-dom
/** The real Usage page against a fake server, through failed reads, Refresh and a restart. */
import { QueryClient } from "@tanstack/svelte-query";
import { mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { createResourceCoordinator } from "../src/lib/resourceVersions/coordinator";
import type { RecordedUsageMachine } from "../src/lib/conversation/recordedUsageWire";
import UsageSettingsWithQueryClient from "./fixtures/UsageSettingsWithQueryClient.svelte";

type Answer = "reading" | { tokens: number } | { fail: string };

// Risk: the page loses good totals, keeps an old failure, or stops following the server after a
// failed open. It also must never start a scan by itself. Only the mounted page holds that state.
it("keeps its totals and recovers through failed opens, failed refreshes and a server restart", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:10Z") });
  const windows = new Map<string, { home: Answer; mac: Answer }>();
  let epoch = "one", revision = 0, refuse = false;
  let next: { home: Answer; mac: Answer } = { home: "reading", mac: "reading" };
  const asks: string[] = [];
  const machine = (name: string, is_home: boolean, answer: Answer): RecordedUsageMachine => {
    const base = { machine_id: name, name, is_home, checking: answer === "reading", reason: null };
    if (answer === "reading") return { ...base, state: "reading", notice: `${name} is not in these totals yet.` };
    if ("fail" in answer) return { ...base, state: "missing", reason: answer.fail, notice: `${name} is not in these totals. ${answer.fail}` };
    return { ...base, state: "included", notice: null };
  };
  const body = (window: string) => {
    const held = windows.get(window);
    if (!held) return { held: false, summary: null, machines: [] };
    const day = new URLSearchParams(window).get("untilDay")!, hourStart = new URLSearchParams(window).get("sinceTime") ?? undefined;
    const answered = Object.entries(held).flatMap(([name, answer]) => typeof answer === "object" && "tokens" in answer ? [{ name, tokens: answer.tokens }] : []);
    return { held: true, machines: [machine("home", true, held.home), machine("mac", false, held.mac)],
      summary: answered.length === 0 ? null : { contractVersion: 5, readAt: "2026-12-22T10:00:00Z", timeZone: "UTC", sinceDay: day, untilDay: day, scanDurationMs: 1,
        pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
        buckets: answered.map(({ name, tokens }) => ({ day, hourStart, provider: "claude", model: name, costUsd: 1, cacheSavingsUsd: 0, costSource: "modelPriced", records: 1, unpricedRecords: 0, sessions: 1,
          totals: { uncachedInputTokens: tokens, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 } })),
        sources: answered.map(({ name }) => ({ machineId: name, machineName: name, fingerprint: { hostId: name, provider: "claude", resolvedHomePath: "/sample", volumeId: name },
          status: "ok", scannedFiles: 1, skippedFiles: 0, malformedRecords: 0, distinctSessions: 1, message: null })) } };
  };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://panels");
    if (init.method === "POST") {
      asks.push(url.pathname.split("/").at(-1)!);
      if (refuse) return Response.json({ detail: "The server is away." }, { status: 500 });
      windows.set(url.search.slice(1), { ...next }); revision++;
      return Response.json(body(url.search.slice(1)));
    }
    if (url.pathname === "/api/resource-versions")
      return Response.json({ epoch, resources: JSON.parse(url.searchParams.get("keys")!).map((key: string) => ({ key, revision: String(revision) })) });
    if (url.pathname === "/api/resource-body") {
      const key = url.searchParams.get("key")!;
      return Response.json({ epoch, key, revision: String(revision), body: body(key.split("?")[1]) });
    }
    return Response.json({ drivers: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const coordinator = createResourceCoordinator(client);
  /** The newest window's machines answer, and the change signal reaches the page. */
  const answer = async (answers: Partial<{ home: Answer; mac: Answer }>) => {
    Object.assign([...windows.values()].at(-1)!, answers); revision++;
    await coordinator.refresh();
  };
  const total = () => document.querySelector("[data-usage-total]")?.textContent ?? null;
  const said = () => [...document.querySelectorAll("[data-screen=usage] > p, [data-screen=usage] .settings-row-title")].map(line => line.textContent?.trim());
  const button = (name: string) => [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === name)!;
  const refresh = async () => {
    await expect.poll(() => button("Refresh").disabled).toBe(false);
    button("Refresh").click();
  };

  // On a phone the page draws its own Refresh. A wide window lifts it to the Stage's line.
  (window as unknown as { happyDOM: { setViewport(size: { width: number }): void } }).happyDOM.setViewport({ width: 390 });

  // The window does not open. Refresh recovers, and the page follows each machine.
  refuse = true;
  const page = mount(UsageSettingsWithQueryClient, { target: document.body, props: { client } });
  await expect.poll(said).toEqual(["Usage unavailable"]);
  refuse = false;
  await refresh();
  await expect.poll(() => asks).toEqual(["open", "refresh"]);
  await expect.poll(() => windows.size).toBe(1);
  // A first read can take minutes, so the page names the machines before it has any totals.
  await expect.poll(said).toEqual(["home is not in these totals yet.", "mac is not in these totals yet."]);
  await answer({ home: { tokens: 100 } });
  await expect.poll(total).toBe("100");
  expect(said()).toEqual(["mac is not in these totals yet."]);
  await answer({ mac: { tokens: 20 } });
  await expect.poll(total).toBe("120");
  expect(said()).toEqual([]);

  // 24 hours: the home fails in the new window, and a second Refresh in the same minute works.
  vi.setSystemTime(new Date("2026-12-22T10:01:10Z"));
  next = { home: { fail: "The scan failed." }, mac: { tokens: 20 } };
  await refresh();
  await expect.poll(said).toEqual(["Usage could not refresh. The scan failed."]);
  expect(total()).toBe("120");
  next = { home: { tokens: 200 }, mac: { tokens: 20 } };
  await refresh();
  await expect.poll(total).toBe("220");
  expect(said()).toEqual([]);

  // A restarted server holds nothing. The page keeps its totals, says nothing and asks nobody.
  button("7d").click();
  await expect.poll(() => asks.at(-1)).toBe("open");
  await expect.poll(total).toBe("220");
  await expect.poll(() => button("Refresh").disabled).toBe(false);
  const before = asks.length;
  windows.clear(); epoch = "two"; revision++;
  await coordinator.refresh();
  expect([total(), said(), asks.length]).toEqual(["220", [], before]);
  // Refresh then keeps the totals while the machines read, and when the home fails.
  next = { home: "reading", mac: "reading" };
  await refresh();
  await expect.poll(() => windows.size).toBe(1);
  await answer({ mac: { tokens: 20 } });
  expect([total(), said()]).toEqual(["220", []]);
  await answer({ home: { fail: "The scan failed." } });
  await expect.poll(said).toEqual(["Usage could not refresh. The scan failed."]);
  expect(total()).toBe("220");
  await unmount(page); coordinator.stop(); vi.useRealTimers(); vi.unstubAllGlobals();
});
