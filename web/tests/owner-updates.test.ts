import { usedOnAnotherDay } from "../src/lib/phone/installedApp.svelte";
import { showStoppedCard } from "../src/lib/connections/stopped";
import { blinks, due } from "../src/lib/wrapped/draw";
import { wrappedCard } from "../src/lib/wrapped/month.svelte";
import { agentProgramCard } from "../src/lib/updates/agentPrograms.svelte";
import { homeMove, keptFolderCard, lostSignInCard, movingHomeCard } from "../src/lib/updates/movedFolder.svelte";
import { releasePageCard, RELEASE_PAGE_HREF } from "../src/lib/updates/releasePage.svelte";
import { sidebarQueue, sidebarRequests, type SidebarCard } from "../src/lib/sidebarCards";
import { offerTimeLeft } from "../src/lib/stickers/offer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { performUpdateAction, settleUpdateStarting, updateAccepted, updateStarting, updateActionRoute } from "../src/lib/updates/api";
import { UPDATE_CONFIRMATION_MS, UPDATE_DONE_HOLD_MS } from "../src/lib/updates/config";
import { atUpdateDeadline } from "../src/lib/updates/deadline";
import { updateCard, updatePresentation, updateSuccess, type UpdatePresentationInput } from "../src/lib/updates/logic/presentation";
import { update_card } from "../../server/environments/updates/logic/card";
import type { UpdateStatus, MachineUpdateState } from "../src/lib/updates/contracts";
import { desktopUpdateCover } from "../src/desktop/updateCover";
import { startingUpdateProgress, updateCoverView, type UpdateSession } from "../src/lib/updates/cover";
import { noteServerTime } from "../src/lib/serverClock";
import { updateActionErrorText, updateActionPlace, updateErrorStays } from "../src/lib/updates/logic/actionError";

const attempt = { attempt_id: "a1", from_sha: "1".repeat(40), to_sha: "2".repeat(40),
  state: "failed" as const, completed_at: new Date(0).toISOString(), detail: null, deadline_at: null, interruption: null };
const withCard = (value: Omit<UpdateStatus, "card">): UpdateStatus => ({ ...value, card: update_card(value) });
const status: UpdateStatus = withCard({ state: "available", allowed_actions: ["update"], writes_admitted: true, write_pause_reason: null,
  client_versions: [], machines: [], available_machines: [], interruption: { stops_agents: false, agents: [], machine_ids: [] },
  available: { app_sha: "2".repeat(40) }, attempt: null, app_sha: "1".repeat(40), detail: null, deadline_at: null });
const machine = (name: string, state: MachineUpdateState["state"]): MachineUpdateState => ({
  machine_id: name, name, platform: "linux", present: state !== "waiting", build_id: "old", target_build_id: "new",
  changed: true, state, attempt_id: "old", request_id: name, detail: null, can_retry: state === "failed",
});
const base: UpdatePresentationInput = { status, connection: "connected", pageIsBehind: false, covered: false, success: null, now: 1000 };
const at = (state: UpdateStatus["state"], extra: Partial<UpdateStatus> = {}) => withCard({ ...status, state, ...extra });
const session: UpdateSession = { progress: null, observedAttempt: null, success: null, continued: null };
const cover = { status, connection: "connected", starting: false, accepted: null, pause: null, behind: false,
  session, now: 1000 } as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  updateStarting.set(null);
  updateAccepted.set(null);
});

function setupRequests(press: () => void) {
  const iphone: SidebarCard = { id: "phone", picture: "add-iphone", kind: "step", size: "medium", otherDevice: true,
    title: "Regular Staff on iPhone", line: "Know when agents need you.", action: "Add iPhone", press,
    running: "Finish on your iPhone", done: { title: "iPhone added", line: "Mira's iPhone is connected.", picture: "iphone-added" } };
  const notifications: SidebarCard = { id: "notify", picture: "notifications", kind: "step", size: "slim",
    title: "Turn on notifications", action: "Turn on", press, running: "Allow it in the prompt", done: { title: "Notifications on" } };
  const computer: SidebarCard = { id: "mac", picture: "another-computer", kind: "step", size: "medium", otherDevice: true,
    title: "Add another computer", line: "Run agents on a Mac or Linux box.", action: "Add computer", press,
    running: "Waiting for Studio Mac", done: { title: "Studio Mac added" } };
  const old: SidebarCard = { id: "old", picture: "old-iphone", kind: "cleanup", size: "slim",
    title: "Remove Old iPhone", action: "Remove", press, running: "Removing…",
    done: { title: "Old iPhone removed", line: "Regular Staff is off it." } };
  return { iphone, notifications, computer, old };
}

describe("the update cover and sidebar", () => {
  it("waits for the visible sidebar, rotates independent of arrival order and keeps a story through interruptions", async () => {
    const storage = new Map<string, string>();
    const open = () => sidebarQueue({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
    const offer = (id: string): SidebarCard => ({ id, kind: "offer", title: id, size: "medium" });
    const a = offer("a"), b = offer("b"), story = offer("story");
    const first = open();
    first.show([b], false);
    expect(get(first)).toBeNull();
    first.show([b, a]);
    expect(get(first)).toBe(a);
    first.show([a, b]);
    expect(get(first)).toBe(a);
    const second = open();
    second.show([a, b]);
    expect(get(second)).toBe(b);
    second.dismiss(b);
    expect(get(second)).toBeNull();
    const third = open();
    const choose = vi.fn(async () => story);
    const notice: SidebarCard = { ...a, id: "notice", kind: "notice" };
    third.show([a], false, choose);
    third.show([a, notice], true, choose);
    expect(choose).not.toHaveBeenCalled();
    third.show([a, b], true, choose);
    third.show([a], true, choose);
    await vi.waitFor(() => expect(get(third)).toBe(story));
    third.show([a, { ...b, id: "work", phase: "running" }], true, choose);
    expect(get(third)?.id).toBe("work");
    third.show([a], true, choose);
    expect(get(third)).toBe(story);
    third.dismiss(story);
    expect(get(third)).toBeNull();
    expect(choose).toHaveBeenCalledOnce();
    const resumed = open();
    resumed.show([{ ...a, phase: "running" }], true, choose);
    const retry = { ...a, action: "Try again" };
    resumed.show([retry], true, choose);
    expect(get(resumed)).toBe(retry);
  });

  it("keeps a single window open for three weeks without swapping cards under the reader", async () => {
    vi.useFakeTimers();
    const start = new Date(2027, 0, 4, 10).getTime();
    vi.setSystemTime(start);
    const weekly = new Map([[0, "one"], [7, "two"], [14, "three"]]);
    const queue = sidebarQueue();
    const offer: SidebarCard = { id: "offer", title: "Offer", kind: "offer", size: "medium" };
    const choose = async () => {
      const id = weekly.get(Math.floor((Date.now() - start) / 86_400_000));
      return id ? { ...offer, id } : null;
    };
    try {
      queue.show([offer], true, choose);
      await vi.advanceTimersByTimeAsync(0);
      expect(get(queue)?.id).toBe("one");
      queue.dismiss(get(queue)!);
      queue.activity(true, () => false);
      expect(get(queue)).toBeNull();
      for (let day = 1; day <= 21; day++) {
        const before = get(queue);
        await vi.advanceTimersByTimeAsync(86_400_000);
        queue.show([offer], true, choose);
        queue.activity(true, () => true);
        expect(get(queue)).toBe(before);
        if (day === 14) {
          queue.activity(false, () => false);
          expect(get(queue)).toBe(before);
          await vi.advanceTimersByTimeAsync(30 * 60_000);
        }
        queue.activity(day !== 14, () => false);
        await vi.advanceTimersByTimeAsync(0);
        expect(get(queue)?.id).toBe(day === 7 ? "two" : day === 14 ? "three" : "offer");
      }
    } finally {
      queue.destroy();
    }
  });

  it("shows one sidebar card through an outage, an update, dismissal and completion on another device, dates the sticker offer, and carries a month from its offer to its page", async () => {
    const failed = at("failed", { attempt, allowed_actions: ["retry"] });
    expect(updatePresentation({ ...base, status: undefined }).state).toBeNull();
    expect(updatePresentation({ ...base, status: at("not_checked") }).state).toBeNull();
    expect(updatePresentation({ ...base, pageIsBehind: true }).state).toBe("refresh_needed");
    expect(updatePresentation({ ...base, covered: true }).state).toBeNull();
    // An app too old for its home needs the update page, even with no server update and newer screens waiting.
    expect(updatePresentation({ ...base, status: at("up_to_date"), pageIsBehind: true, appTooOld: true }).state).toBe("app_too_old");
    expect(updatePresentation({ ...base, connection: "unreachable" })).toEqual({ state: "unreachable" });
    // Risk: a card appears although nothing failed, or a closed card hides a new failure.
    const programs = (...states: string[]) => agentProgramCard({ agent_programs: [{ machine_id: "desk", name: "Desk", state: "done",
      programs: states.map(state => ({ backend_key: state, name: state, result: "", state: state.startsWith("failed") ? "failed" : state,
        ...(state.startsWith("failed") || state === "models_failed" ? { retry_id: state } : {}) })) }] } as unknown as UpdateStatus);
    expect(programs("updated", "unchanged", "manual", "cancelled", "waiting", "updating", "models_failed")).toBeNull();
    expect(programs("failed", "manual")).toMatchObject({ title: "An agent did not update", line: "failed on Desk" });
    programs("failed")!.close!();
    expect(programs("failed")).toBeNull();
    expect(programs("failed", "failed2", "failed3")).toMatchObject({ title: "3 agents did not update", line: "failed on Desk, and 2 more" });
    // Risk: a closed card hides the next failed move or the next lost sign-in.
    const kept = (id: string, again: boolean) => keptFolderCard({ kept_folder: { id, again } } as UpdateStatus);
    expect(keptFolderCard(status)).toBeNull();
    expect(kept("one", true)).toMatchObject({ title: "Your home kept its old folder", line: expect.stringContaining("The next update tries again.") });
    kept("one", true)!.close!();
    expect(kept("one", true)).toBeNull();
    expect(kept("two", false)!.line).toContain("You need to do nothing.");
    const lost = (...names: string[]) => lostSignInCard({ attempt: { attempt_id: "a1" }, lost_sign_ins: names.map(name =>
      ({ agent: "Claude", name, machine: "Desk", machine_id: "desk", backend_key: "claude", account_id: name })) } as UpdateStatus);
    expect(lost()).toBeNull();
    expect(lost("Work")).toMatchObject({ title: "An account is signed out", line: 'Claude account "Work" on Desk', action: "Sign in again" });
    lost("Work")!.close!();
    expect(lost("Work")).toBeNull();
    expect(lost("Work", "Home", "Third")).toMatchObject({ title: "3 accounts are signed out", line: 'Claude account "Work" on Desk, and 2 more' });
    const away = updateCard("unreachable", undefined);
    expect(movingHomeCard(away)).toBe(away);
    homeMove.now = { state: "moves" };
    expect(movingHomeCard(away)).toMatchObject({ title: "Regular Staff is updating", picture: "update" });
    expect(movingHomeCard(away).action).toBeUndefined();
    homeMove.now = { state: "stopped", report: "/report.txt" };
    expect(movingHomeCard(away).title).toBe("Regular Staff is off on this computer");
    homeMove.now = null;
    const press = vi.fn();
    const { iphone, notifications, computer, old } = setupRequests(press);
    const storage = new Map<string, string>();
    const open = () => sidebarQueue({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
    const first = open();
    const waiting = [old, iphone, computer, notifications];
    first.show(waiting);
    expect(get(first)).toBe(notifications);
    const version = updateCard("available", status);
    const problem = updateCard("offline", undefined);
    first.show([...waiting, version, problem]);
    expect(get(first)?.title).toBe("This device is offline");
    first.show([...waiting, version]);
    expect(get(first)).toMatchObject({ title: "Update Regular Staff", size: "medium", statusAction: "install" });
    expect(updateCard("failed", failed)).toMatchObject({ title: "Update didn't install", size: "large", kind: "problem", statusAction: "retry" });
    expect(updateCard("failed", withCard({ ...failed, allowed_actions: [] })).action).toBeUndefined();
    // No Retry, and the server also refused the newest release: the card must say so.
    expect(updateCard("failed", withCard({ ...failed, allowed_actions: [], detail: "Refused." })).line).toBe("The newest release cannot be trusted.");
    expect(updateCard("failed", failed).line).toBeUndefined();
    expect(updateCard("check_unavailable", at("check_unavailable", { detail: "Refused." })).line).toBe("The newest release cannot be trusted.");
    const { card: _card, ...older } = status;
    expect(updateCard("available", older)).toMatchObject({ title: "Refresh Regular Staff", statusAction: "refresh" });
    first.show(waiting);
    expect(get(first)).toBe(notifications);
    first.dismiss(notifications);
    expect(get(first)).toBeNull();

    vi.useFakeTimers();
    const second = open();
    second.show(waiting);
    expect(get(second)).toBe(iphone);
    const completed = [old, { ...iphone, phase: "done" as const }, computer];
    second.show(completed);
    vi.advanceTimersByTime(7999);
    second.show(completed);
    expect(get(second)?.done?.title).toBe("iPhone added");
    vi.advanceTimersByTime(1);
    expect(get(second)).toBeNull();
    expect(press).not.toHaveBeenCalled();
    const third = open();
    third.show([old, computer]);
    expect(get(third)).toBe(computer);

    // The × hides a stopped connection until another one stops, or the same one stops again.
    const account = (account_id: string, service_name: string, stopped_at: number | null) => ({ account_id, service: account_id, service_name, name: null,
      auth_type: "oauth2", permission: "changes", scripts: [], state: stopped_at === null ? "active" : "signed_out", stopped_at, updated_at: 0 }) as const;
    const stopped = () => Object.values(get(sidebarRequests))[0];
    showStoppedCard([account("gmail", "Gmail", 5), account("notion", "Notion", null)]);
    expect(stopped()).toMatchObject({ kind: "problem", title: "Gmail stopped", action: "Sign in again" });
    stopped()!.close!();
    expect(stopped()).toBeUndefined();
    showStoppedCard([account("gmail", "Gmail", 5), account("notion", "Notion", 7)]);
    expect(stopped()?.title).toBe("Notion stopped");
    showStoppedCard([account("gmail", "Gmail", 9), account("notion", "Notion", 7)]);
    expect(stopped()).toMatchObject({ title: "2 services stopped", line: "Gmail and Notion", action: "See them" });
    // iMessage: the Mac stopped the reading. A closed card comes again only after the reading worked.
    const messages = (reading: boolean | null) => ({ ...account("imessage", "iMessage", null), mac: { machine_id: "mac", name: "Mac", is_away: false, sending: false,
      access: reading === null ? null : { disk: reading, contacts: false }, ...(reading === false && { reading_stopped: true }) } });
    showStoppedCard([messages(false)]);
    expect(stopped()).toMatchObject({ title: "iMessage stopped", line: "Your agents cannot read messages", action: "Allow", picture: "connection-stopped" });
    stopped()!.close!();
    for (const [reading, comes] of [[null, false], [false, false], [true, false], [false, true], [true, false]] as const) {
      showStoppedCard([messages(reading)]);
      expect(!!stopped()).toBe(comes);
    }
    showStoppedCard([]);
    expect(stopped()).toBeUndefined();

    // The sticker offer: after two weeks, for one day, and again after two months.
    const day = 86_400_000, start = 100 * day;
    const left = (days: number, shown: number | null = null, managers = 2) =>
      offerTimeLeft({ now: start + days * day, oldestManager: start, managers, shownAt: shown === null ? null : start + shown * day }) / day;
    expect([left(13), left(14), left(14, null, 1)]).toEqual([0, 1, 0]);
    expect([left(14.25, 14), left(15, 14), left(73, 14), left(74, 14)]).toEqual([.75, 0, 0, 1]);

    // A month: the offer, the work without a way to close it, a failure, and the card that stays until somebody opens the page.
    const december = { month: "2026-12", name: "December", type: null, tokens: 25_000, counting: false }, wrap = vi.fn(), openPage = vi.fn();
    const month = (change: object, waits: string | null = null) =>
      wrappedCard({ offer: december, months: [december], running: null, failed: null, agent: { key: "sample", label: "Sample" }, missing: null, ...change }, waits, { wrap, open: openPage });
    expect(month({ offer: null })).toBeNull();
    const offered = month({})!;
    expect(offered).toMatchObject({ kind: "offer", title: "Your December, wrapped", line: "Sample uses about 25,000 tokens", action: "Wrap it" });
    offered.press!();
    expect(wrap).toHaveBeenCalledWith("2026-12", "sample");
    const nobody = (looking: boolean, silent: string[] = []) => month({ agent: null, offer: { ...december, tokens: null }, missing: { looking, agents: ["Sample", "Other"], silent } });
    expect(nobody(false)).toMatchObject({ line: "Sample or Other must be signed in", action: "Sign in" });
    expect(nobody(true)).toMatchObject({ line: "Looking for your agent…" });
    expect(nobody(true)!.action).toBeUndefined();
    expect(nobody(false, ["Sample"])).toMatchObject({ line: "Sample does not answer", action: "Look at it" });
    expect(month({ running: { month: "2026-12", name: "December", step: "writing" } })).toMatchObject({ id: offered.id, phase: "running", running: "Writing it…" });
    expect(month({ running: { month: "2026-11", name: "November", step: "writing" } })).toBeNull();
    expect(month({ failed: { month: "2026-12", name: "December", problem: "usage_limit", agent: "Sample" } }))
      .toMatchObject({ title: "December is not wrapped yet", line: "Sample reached its limit.", action: "Try again" });
    expect(month({ failed: { month: "2026-12", name: "December", problem: "signed_out", agent: "Other" } }))
      .toMatchObject({ title: "Other is signed out", line: "Sample uses about 25,000 tokens" });
    // A finished page sleeps until the next blink. No eye can move before it wakes, and it must sleep most of the time.
    let wakes = 0, drawn = 0, eye = 0;
    for (let life = 0; life < 30; life += 1 / 60) {
      due.at = Infinity;
      const now = blinks(life, 3);
      if (life < wakes) expect(now).toBe(eye); else { drawn++; wakes = due.at; }
      eye = now;
    }
    expect(eye).toBe(0);
    expect(drawn).toBeLessThan(120);
    const made = { offer: null, months: [{ ...december, type: "The Goat Keeper", tokens: null }] };
    expect(month(made)).toBeNull();
    const ready = month(made, "2026-12")!;
    const fifth = open();
    vi.useFakeTimers();
    fifth.show([ready]);
    vi.advanceTimersByTime(60_000);
    expect(get(fifth)).toBe(ready);
    ready.press!();
    expect(openPage).toHaveBeenCalledWith("2026-12");

    // The page of a release: in place of the short receipt, behind a problem or a version, and gone from the press on.
    const sent = vi.fn().mockResolvedValue(new Response("{}", { headers: { "content-type": "application/json" } }));
    const location = { hash: "", href: "http://home/", origin: "http://home" };
    vi.stubGlobal("fetch", sent);
    vi.stubGlobal("window", Object.assign(Object.create(globalThis), { location }));
    const updated = (attempt_id: string, waits = true) => at("up_to_date", { attempt: { ...attempt, attempt_id, state: "done" }, release_page: { release: "2", line: "Calmer reviews.", waits } });
    expect(releasePageCard(updated("n1", false), "done")).toBeNull();
    expect(releasePageCard(at("up_to_date", { attempt: { ...attempt, state: "done" }, release_page: null }), "done")).toBeNull();
    for (const state of ["available", "failed", "unreachable"] as const) expect(releasePageCard(updated("n1"), state)).toBeNull();
    const news = releasePageCard(updated("n1"), "done")!;
    const sixth = open();
    sixth.show([computer, news]);
    vi.advanceTimersByTime(60_000);
    expect(get(sixth)).toBe(news);
    news.press!();
    expect(location.hash).toBe(RELEASE_PAGE_HREF);
    await vi.waitFor(() => expect(sent.mock.calls[0]?.[0]).toBe("/api/updates/attempts/n1/release-page-seen"));
    expect(releasePageCard(updated("n1"), "done")).toBeNull();
    expect(releasePageCard(updated("n2"), null)).toMatchObject({ line: "Calmer reviews." });

    // The invitation to install waits for the second day on which this browser opens the app.
    const days = new Map<string, string>();
    const browser = { getItem: (key: string) => days.get(key) ?? null, setItem: (key: string, value: string) => void days.set(key, value) };
    expect(["Mon", "Mon", "Thu", "Fri"].map((today) => usedOnAnotherDay(browser, today))).toEqual([false, false, true, true]);
  });

  it("keeps a known restart covered after connection loss, an expired deadline, and screen replacement", () => {
    expect(desktopUpdateCover({ phase: "running", step: "machines", status: null, startedAt: 1, serverAnswers: true }, null))
      .toMatchObject({ phase: "updating", step: "machines", startedAt: 1 });
    const away = { phase: "running", step: "server", startedAt: 1, serverAnswers: false } as const;
    expect(desktopUpdateCover({ ...away, status: null }, null)?.step).toBe("waiting");
    const stopping = at("updating", { attempt: { ...attempt, state: "installing", step: "pausing" } });
    expect(desktopUpdateCover({ ...away, status: stopping }, null)?.step).toBe("restarting");
    expect(desktopUpdateCover({ ...away, status: stopping, serverAnswers: true }, null)?.step).toBe("pausing");
    const issue = { phase: "check_issue", retry: true, detail: "Two checks failed." } as const;
    expect(desktopUpdateCover({ ...issue, status: at("not_checked") }, null))
      .toMatchObject({ lead: "Your work is safe.", detail: "Regular Staff will check again automatically." });
    expect(desktopUpdateCover({ ...issue, status: at("check_unavailable", { detail: "Release refused." }) }, null)?.lead)
      .toBe(issue.detail);
    // A machine failure after a good server update must not say that Regular Staff could not go back.
    const serverDone = at("up_to_date", { attempt: { ...attempt, state: "done" } });
    const nativeFailed = { phase: "failed", detail: "x", restored: false, retry: true, mac: false } as const;
    expect(desktopUpdateCover({ ...nativeFailed, status: serverDone }, null)?.lead).toBe("");
    expect(desktopUpdateCover({ ...nativeFailed, status: at("failed", { attempt: { ...attempt, state: "failed" } }) }, null)?.lead).toBe("Regular Staff couldn't go back.");
    const active = at("updating", { attempt: { ...attempt, state: "preparing" }, machines: [machine("Desk", "failed")], deadline_at: new Date(5000).toISOString() });
    expect(updateCoverView({ ...cover, status: active })).toBeNull();
    expect(updatePresentation({ ...base, status: active }).state).toBe("available");
    expect(updateCard("available", active)).toMatchObject({ phase: "running", running: "Updating…", statusAction: undefined });
    expect(updatePresentation({ ...base, status: active, covered: true }).state).toBeNull();
    expect(updateCoverView({ ...cover, status: { ...active, writes_admitted: false } })?.phase).toBe("updating");
    expect(updateCoverView({ ...cover, status: active, pause: "update" })?.phase).toBe("updating");
    expect(updateCoverView({ ...cover, starting: true })?.phase).toBe("updating");
    const lost = { ...cover, connection: "unreachable" as const };
    expect(updateCoverView({ ...lost, status: active, now: 4999 })?.phase).toBe("updating");
    const late = updateCoverView({ ...lost, status: active, now: 5000 });
    expect(late).toMatchObject({ phase: "late", lead: "Taking longer than usual.", step: "waiting" });
    const restarting = at("updating", { attempt: { ...attempt, state: "installing", step: "restarting", started_at: new Date(100_000).toISOString() } });
    expect(updateCoverView({ ...cover, status: restarting, pressedAt: 7 })?.startedAt).toBe(7);
    noteServerTime(160_000, "heartbeat", 100_000);
    expect(updateCoverView({ ...cover, status: restarting })?.startedAt).toBe(40_000);
    noteServerTime(100_000, "header", 100_000);
    expect(updateCoverView({ ...cover, status: restarting })?.startedAt).toBe(40_000);
    noteServerTime(100_000, "heartbeat", 100_000);
    expect(updateCoverView({ ...lost, status: active, pause: "move" })).toBeNull();
    expect(updateCoverView({ ...lost, status })).toBeNull();
    const recovered = at("up_to_date", { attempt: { ...attempt, state: "done" }, app_sha: attempt.to_sha });
    const handoff = { ...session, observedAttempt: attempt.attempt_id, progress: { deadlineAt: active.deadline_at, view: late! } };
    expect(updateCoverView({ ...lost, session: handoff, status: undefined, now: 5000 })).toEqual(late);
    expect(updateCoverView({ ...cover, session: handoff, status: undefined, now: 4999 })?.phase).toBe("updating");
    expect(updateCoverView({ ...cover, session: handoff, status: recovered, behind: true })?.phase).toBe("updating");
    const desk = { ...machine("Desk", "updating"), attempt_id: attempt.attempt_id };
    const current = { ...desk, state: "current" as const, changed: false, build_id: "new" };
    const returned = (row: MachineUpdateState) => at("up_to_date", { ...recovered, machines: [
      { ...current, machine_id: "Office" }, row, machine("Older", "waiting"),
    ] });
    const pending: MachineUpdateState[] = [
      desk, { ...desk, state: "waiting", present: false }, { ...desk, state: "failed", can_retry: true },
      { ...desk, request_id: "retry" }, { ...current, build_id: "old" }, { ...current, build_id: null },
    ];
    for (const row of pending) {
      const status = returned(row);
      expect(updateCoverView({ ...cover, session: structuredClone(handoff), status })).toBeNull();
      expect(updateSuccess(status, null, attempt.attempt_id, 1000)?.currentAt).toBeNull();
    }
    const ready = returned(current);
    expect(updateCoverView({ ...cover, session: handoff, status: ready })?.phase).toBe("done");
    expect(updateCoverView({ ...cover, session: { ...handoff, observedAttempt: "previous" }, status: ready })).toBeNull();
    expect(updateCoverView({ ...cover, session: handoff, status: returned({ ...current, target_build_id: null }) })?.phase).toBe("done");
    const done = updateCoverView({ ...cover, session: handoff, status: recovered });
    expect(done).toMatchObject({ phase: "done", title: "Updated.", lead: "Opening Regular Staff." });
    const holding = { ...handoff, progress: { ...handoff.progress, view: done!, doneAt: 1000 } };
    expect(updateCoverView({ ...cover, session: holding, status: recovered, now: 1000 + UPDATE_DONE_HOLD_MS - 1 })).toEqual(done);
    expect(updateCoverView({ ...cover, session: holding, status: recovered, now: 1000 + UPDATE_DONE_HOLD_MS })).toBeNull();
    // A page that starts after the hold has ended starts uncovered, or nothing would release it.
    expect(startingUpdateProgress(holding, 1000 + UPDATE_DONE_HOLD_MS - 1)?.view.phase).toBe("updating");
    expect(updateCoverView({ ...cover, session: holding, status: undefined })?.phase).toBe("updating");
    expect(updateCoverView({ ...cover, session: holding, status: returned(desk) })).toBeNull();
    const mac = { ...holding, progress: { ...holding.progress, view: { ...done!, desktopDone: true, detail: "Version 1.2" } } };
    expect(startingUpdateProgress(mac, 1000)).toBe(mac.progress);
    expect(updateCoverView({ ...cover, session: mac, status: undefined })).toBe(mac.progress.view);
    expect(startingUpdateProgress(holding, 1000 + UPDATE_DONE_HOLD_MS)).toBeNull();
  });

  it("uses the settled failure and suppresses it only for the continued attempt", () => {
    const failed = at("failed", { attempt: { ...attempt, detail: "Health check failed" }, allowed_actions: ["retry"] });
    expect(updateCoverView({ ...cover, status: failed })).toMatchObject({
      phase: "failed", lead: "Regular Staff is back as it was.", detail: "Health check failed", retry: "Try again", continue: "Continue",
    });
    expect(updateCoverView({ ...cover, status: failed, session: { ...session, continued: attempt.attempt_id } })).toBeNull();
    const waiting = withCard({ ...failed, available: null, allowed_actions: [] });
    const closed = withCard({ ...waiting, writes_admitted: false });
    const first = updateCoverView({ ...cover, status: closed });
    expect(first).toMatchObject({ pendingLead: true, retry: "Try again", retryUntil: 61_000, continue: "Continue" });
    const waitingSession = { ...session, retryWait: { attempt: attempt.attempt_id, until: first!.retryUntil! } };
    expect(updateCoverView({ ...cover, status: waiting, session: waitingSession, now: 1500 })?.retryUntil).toBe(61_000);
    const after = { ...cover, session: waitingSession, now: 61_000 };
    expect(updateCoverView({ ...after, status: waiting })?.retry).toBeUndefined();
    expect(updateCoverView({ ...after, status: failed })).toMatchObject({ retry: "Try again", retryUntil: 0 });
    for (const change of [{ state: "check_unavailable" as const }, { available: { app_sha: "other" } }]) {
      const status = withCard({ ...waiting, ...change });
      expect(updateCoverView({ ...cover, session: waitingSession, status })).toMatchObject({ retry: undefined, retryUntil: 0 });
    }
    const native = { phase: "failed", detail: "Health check failed", restored: true, retry: false, mac: false, status: waiting } as const;
    vi.useFakeTimers();
    vi.setSystemTime(60_999);
    expect(desktopUpdateCover({ ...native, retryUntil: first!.retryUntil }, null)?.retry).toBe("Try again");
    vi.setSystemTime(61_000);
    expect(desktopUpdateCover({ ...native, retryUntil: first!.retryUntil }, null)?.retry).toBeUndefined();
    expect(desktopUpdateCover({ ...native, mac: true, status: null, retry: true }, null)?.retry).toBe("Try again");
    const superseded = withCard({ ...failed, state: "available", allowed_actions: ["update"] });
    expect(updateCoverView({ ...cover, status: superseded, session: { ...session, observedAttempt: attempt.attempt_id } }))
      .toMatchObject({ phase: "failed", retry: undefined, continue: "Continue" });
    const unresolved = withCard({ ...waiting, writes_admitted: false, attempt: { ...failed.attempt!, rollback_failed: true } });
    expect(updateCoverView({ ...cover, status: unresolved })).toMatchObject({ phase: "failed", lead: "Regular Staff couldn't go back.", retry: undefined, continue: undefined });
  });

  it("starts the eight-second notice after the last machine becomes current, including across a reload", () => {
    const complete = at("up_to_date", { attempt: { ...attempt, state: "done" }, app_sha: attempt.to_sha });
    const working = at("up_to_date", { ...complete, machines: [{ ...machine("Desk", "waiting"), attempt_id: attempt.attempt_id }] });
    const pending = updateSuccess(working, null, null, 60_000);
    expect(pending?.currentAt).toBeNull();
    expect(updatePresentation({ ...base, status: working, success: pending, now: 60_000 }).state).toBeNull();
    const native = { attemptId: attempt.attempt_id, completedAt: 80_000 };
    expect(updateSuccess(complete, null, null, 81_000, false, native)?.currentAt).toBe(80_000);
    expect(updateSuccess(complete, null, null, 81_000, false, { ...native, completedAt: null })).toBeNull();
    const covered = updateSuccess(complete, null, attempt.attempt_id, 81_000, true, native);
    expect(covered?.currentAt).toBeNull();
    const revealed = updateSuccess(complete, covered, attempt.attempt_id, 95_000, false, native);
    expect(revealed?.currentAt).toBe(95_000);
    expect(updateSuccess(complete, structuredClone(revealed), null, 96_000, false, native)).toEqual(revealed);
    const matched = at("up_to_date", { ...complete, machines: [
      { ...working.machines[0], state: "current", changed: false, present: true, build_id: "new" },
      machine("Older", "updating"),
    ] });
    const current = updateSuccess(matched, structuredClone(pending), null, 61_000);
    const nextRead = updateSuccess(matched, structuredClone(current), null, 62_000);
    const expires = 61_000 + UPDATE_CONFIRMATION_MS;
    expect(updatePresentation({ ...base, status: matched, success: nextRead, now: expires - 1 }).state).toBe("done");
    expect(updatePresentation({ ...base, status: matched, success: nextRead, now: expires }).state).toBeNull();
    expect(updateCard("done", complete)).toMatchObject({ done: { title: "Updated", line: undefined } });
    expect(updateCard("done", complete, "0.0.4120").done?.line).toBe("Now on 0.0.4120.");
  });

  it("only gives failed machines a card and groups their names for the rail", () => {
    const failed = machine("Desk", "failed");
    const working = machine("Server", "updating");
    const unavailable = machine("Away", "waiting");
    const mixed = at("up_to_date", { machines: [working, unavailable, failed] });
    expect(updatePresentation({ ...base, status: mixed }).state).toBe("machine_failed");
    expect(updateCard("machine_failed", mixed)).toMatchObject({ title: "Desk didn't update", statusAction: "retry_machines" });
    expect(updatePresentation({ ...base, status: at("available", { machines: [failed] }) }).state).toBe("machine_failed");
    const multiple = at("up_to_date", { machines: [failed, machine("Office", "failed")] });
    expect(updateCard("machine_failed", multiple).title).toBe("2 machines didn't update");
    expect(updatePresentation({ ...base, status: at("up_to_date", { machines: [working, unavailable] }) }).state).toBeNull();
  });
});

describe("owner update actions", () => {
  it("maps each press to its contract route, naming the running version", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const withAttempt = { ...status, attempt };
    await performUpdateAction(status, { action: "install" });
    settleUpdateStarting(withAttempt);
    await performUpdateAction(withAttempt, { action: "retry" });

    expect(fetch.mock.calls.map(([path, init]) => [path, init?.body ? JSON.parse(String(init.body)) : null])).toEqual([
      ["/api/updates/install", { app_sha: "2".repeat(40) }],
      ["/api/updates/attempts/a1/retry", null],
    ]);
    for (const [, init] of fetch.mock.calls) expect(init?.headers).toMatchObject({ "X-Regular-Staff-App-SHA": "1".repeat(40) });
  });

  it("retries a retained machine target rather than the latest server attempt, without a global restart", async () => {
    const retained = machine("desk/one", "failed");
    const second = { ...machine("office", "failed"), attempt_id: "other" };
    const current = { ...status, attempt: { ...attempt, attempt_id: "new" }, machines: [retained, second, machine("away", "waiting")] };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Desk already changed" }), { status: 409 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    await expect(performUpdateAction(current, { action: "retry_machines" })).rejects.toThrow("Desk already changed");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/updates/attempts/old/machines/desk%2Fone/retry", "/api/updates/attempts/other/machines/office/retry",
    ]);
    expect(get(updateStarting)).toBeNull();
    expect(() => updateActionRoute({ ...current, machines: [{ ...retained, can_retry: false }] },
      { action: "retry_machine", machine_id: retained.machine_id })).toThrow("no longer available");
  });

  it("holds Updating… until the server's answer moves, drops it on a refusal, and keeps the error of a press on its own card", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { answer = resolve; })));
    const pressed = performUpdateAction(status, { action: "install" });
    expect(get(updateStarting)).not.toBeNull();
    await performUpdateAction(status, { action: "install" });
    answer(new Response("{}"));
    await pressed;
    settleUpdateStarting(status);
    expect(get(updateStarting)).not.toBeNull();
    settleUpdateStarting(at("updating", { attempt }));
    expect(get(updateStarting)).toBeNull();

    const refused = performUpdateAction(status, { action: "install" });
    answer(new Response(JSON.stringify({ detail: "The selected release is no longer ready." }), { status: 409 }));
    await expect(refused).rejects.toThrow("The selected release is no longer ready.");
    expect(get(updateStarting)).toBeNull();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);

    // A lost request and the proxy of a home that restarts are no answer. A bare status is a refusal without words.
    const pressWith = async (reply: () => Promise<Response>) => {
      vi.stubGlobal("fetch", vi.fn(reply));
      updateStarting.set(null);
      return updateActionErrorText(await performUpdateAction(status, { action: "install" }).catch(cause => cause));
    };
    expect(await pressWith(() => Promise.reject(new TypeError("Failed to fetch")))).toBeNull();
    expect(get(updateStarting)).not.toBeNull();
    expect(await pressWith(async () => new Response("Bad Gateway", { status: 502 }))).toBeNull();
    expect(await pressWith(async () => new Response("Internal Server Error", { status: 500 }))).toBe("Regular Staff could not start the update. Try again.");
    expect(await pressWith(async () => Response.json({ detail: "Try again in a minute." }, { status: 409 }))).toBe("Try again in a minute.");

    const pressedOn = updateActionPlace(status, "available", false)!;
    const failed = at("failed", { attempt });
    expect(updateErrorStays(pressedOn, updateActionPlace(status, "available", false))).toBe(true);
    expect(updateErrorStays(pressedOn, updateActionPlace(status, null, true))).toBe(true);
    for (const now of [updateActionPlace(status, "unreachable", false), updateActionPlace(status, "offline", false), updateActionPlace(status, null, false),
      updateActionPlace(status, "refresh_needed", false), updateActionPlace({ ...status, attempt }, "available", false), updateActionPlace(failed, "failed", false)])
      expect(updateErrorStays(pressedOn, now)).toBe(false);
    const machines = (name: string) => at("up_to_date", { machines: [machine(name, "failed")] });
    expect(updateErrorStays(updateActionPlace(machines("Desk"), "machine_failed", false)!, updateActionPlace(machines("Office"), "machine_failed", false))).toBe(false);
  });

  it("expires a deadline on time without browser timer overflow", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal("window", globalThis);
    const expired = vi.fn();
    const cancel = atUpdateDeadline(30 * 86_400_000, expired);
    await vi.advanceTimersByTimeAsync(30 * 86_400_000 - 1);
    expect(expired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(expired).toHaveBeenCalledOnce();
    cancel();
  });
});
