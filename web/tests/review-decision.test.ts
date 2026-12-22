/** The one owner of decisions, through drops, reopened apps, refusals and Undo.
 *
 * Risk: a decision made while the connection is down is lost, counts twice, or disappears with
 * no reason. The fake server below keeps receipts like the real one, so a test asks how often a
 * decision counted, not which calls were made. `server/tests` proves the receipts themselves.
 */
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewDecision } from "../src/lib/review/decision";
import { PlannerFetchError, type FetchOptions } from "../src/lib/api";
import { updateCard } from "../src/lib/updates/logic/presentation";
import { afterFailure, retryDelay } from "../src/lib/review/sendFailure";

const { transport } = vi.hoisted(() => ({ transport: vi.fn() }));
vi.mock("../src/lib/api", async importOriginal => ({ ...await importOriginal<typeof import("../src/lib/api")>(), fetchJson: transport }));
vi.mock("../src/lib/resourceVersions/refresh", () => ({ refreshScreen: vi.fn().mockResolvedValue(undefined) }));
// The draft store of one tab. Another tab, or the app after a restart, finds nothing there.
vi.mock("../src/lib/review/messages", () => ({ readReviewDraft: async () => [] }));

const network = () => new PlannerFetchError("network error", "network");
const ours = (status: number, code = "validation") => new PlannerFetchError("Refused.", code, { status, isPlannerError: true });

let stored: Map<string, string>;
let windows: { deliver: (key: string) => void }[];
let counted: Record<string, unknown>[];
let receipts: Map<string, unknown>;
/** What happens to the next POSTs. "lost_before" and "lost_after" are a drop around the save. */
let fate: (Error | "refused" | "lost_before" | "lost_after" | "hangs")[];

function serve(path: string, { method = "GET", body, signal }: FetchOptions = {}): Promise<unknown> {
  const [ticket_id, operation_id] = [path.split("/")[3], path.split("/").at(-1)!];
  if (method === "GET") return Promise.resolve({ receipt_contract: 1, receipt: receipts.get(operation_id) ?? null });
  const next = fate.shift();
  if (next instanceof Error) return Promise.reject(next);
  if (next === "lost_before") return Promise.reject(network());
  if (next === "hangs") return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(network())));
  const command = body as Record<string, unknown>;
  if (!receipts.has(operation_id)) {
    const applied = next !== "refused";
    if (applied) counted.push(command);
    receipts.set(operation_id, {
      operation_id, ticket_id, decision: command.decision, field: command.field, proposal_id: command.proposal_id, created_at: 1,
      outcome: applied ? "applied" : "refused",
      transition: applied ? { stage: "s", ceiling: "s", ceiling_holder: { kind: "owner", id: "owner" }, ticket_status: "agent_owned", proposal_id: 3 } : null,
      error: applied ? null : { code: "validation", message: "the visible proposal changed", detail: {} },
    });
  }
  return next === "lost_after" ? Promise.reject(network()) : Promise.resolve({ receipt_contract: 1, receipt: receipts.get(operation_id) });
}

/** Real lock order, shared by all windows. */
function locks() {
  const tails = new Map<string, Promise<unknown>>();
  return { request: (name: string, options: { ifAvailable?: boolean }, action: (lock: object | null) => Promise<unknown>) => {
    if (options.ifAvailable && tails.has(name)) return action(null);
    const run = (tails.get(name) ?? Promise.resolve()).then(() => action({}));
    const tail = run.catch(() => {}).then(() => { if (tails.get(name) === tail) tails.delete(name); });
    tails.set(name, tail);
    return run;
  } };
}

/** Open the app: a fresh page on the same device. */
async function open(connected: boolean) {
  vi.resetModules();
  const { connectionStatus } = await import("../src/lib/liveSocket");
  const decisions = await import("../src/lib/review/decision");
  const { returnSign } = await import("../src/lib/review/returnSign");
  const sign = returnSign(() => {}, () => {});
  const hears: ((event: { key: string }) => void)[] = [];
  const changed = (key: string) => { for (const other of windows) if (other !== self) other.deliver(key); };
  const page = { localStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); changed(key); },
    removeItem: (key: string) => { if (stored.delete(key)) changed(key); },
    key: (index: number) => [...stored.keys()][index] ?? null,
    get length() { return stored.size; }
  }, addEventListener: (_: string, listener: (event: { key: string }) => void) => hears.push(listener), removeEventListener: () => { hears.length = 0; } };
  const self = { deliver: (key: string) => hears.forEach(hear => hear({ key })) };
  windows.push(self);
  vi.stubGlobal("window", page);
  connectionStatus.set(connected ? "connected" : "unreachable");
  const stop = decisions.startDecisionSending();
  return {
    ...decisions,
    connect: (up: boolean) => connectionStatus.set(up ? "connected" : "unreachable"),
    close: () => { stop(); windows.splice(windows.indexOf(self), 1); },
    waiting: () => get(decisions.waitingDecisions),
    returned: () => get(decisions.returnedDecisions),
    dropped: () => sign.dropped(get(decisions.waitingDecisions)),
    /** The connection sign, on a Ticket that waits for no decision any more. */
    sign: (shown: typeof lost | null = lost, waits: boolean | "not_shown" = false, page: string | null = null) => sign.card(shown, lost,
      { waiting: get(decisions.waitingDecisions), returned: get(decisions.returnedDecisions), waits: () => waits, review: null, page }),
  };
}
const lost = updateCard("unreachable", undefined);
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const identity = JSON.stringify(["ticket", 2]);
const note = "  Keep the scope.\n\nRetain Unicode: café.  ";
const approve = (message = note): ReviewDecision => ({ action: "approve", body: {
  proposal_id: 2, message, next_ceiling: "needs_implementation", next_holder: { kind: "owner", id: "owner" }
} });

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  stored = new Map(); windows = []; counted = []; receipts = new Map(); fate = [];
  vi.stubGlobal("navigator", { locks: locks() });
  transport.mockReset().mockImplementation(serve);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("counts once with no second press when the drop comes before the press, before the save or after it", async () => {
  for (const drop of ["press", "lost_before", "lost_after", "hangs"] as const) {
    counted = [];
    const app = await open(drop !== "press");
    if (drop !== "press") fate = [drop];
    const outcome = app.submitReviewDecision("ticket", "plan", approve());
    await settle(app.DECISION_ANSWER_MS);
    expect(await outcome, drop).toBe("waiting");
    await settle(1);
    expect(app.waiting(), drop).toHaveLength(1);
    app.connect(false);
    await settle(60_000);
    app.connect(true);
    await settle();
    expect(counted, drop).toEqual([expect.objectContaining({ decision: "approve", proposal_id: 2, message: note })]);
    expect(app.waiting(), drop).toEqual([]);
    // The receipt is read first, so a decision that the server already has is never posted again.
    const posts = transport.mock.calls.filter(([, options]) => options?.method === "POST").length;
    expect(posts, drop).toBe(drop === "press" || drop === "lost_after" ? 1 : 2);
    transport.mockClear();
    app.close();
  }
});

it("counts once after the app closed offline and two windows opened, also when one closes in its send", async () => {
  const first = await open(false);
  await first.submitReviewDecision("ticket", "plan", approve());
  first.close();
  // Written by an older version, which has no record of its sends.
  const older = JSON.parse(stored.get(`panels:decision-operation:v1:${identity}`)!);
  delete older.lastTryAt; delete older.serverErrors;
  stored.set(`panels:decision-operation:v1:${identity}`, JSON.stringify(older));
  fate = ["hangs"];
  const left = await open(true);
  const right = await open(true);
  await settle();
  expect(counted).toHaveLength(0);
  // The send of one window is still on its way, and the other's own wait ends. Without the lock, both send.
  await settle(10_000);
  expect(transport.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  left.close();
  await settle(10_000);
  expect(counted).toHaveLength(1);
  expect(right.waiting()).toEqual([]);
  expect(stored.size).toBe(0);
});

it("brings back a refused decision and one with five server errors, with note and reason, also after a reload", async () => {
  for (const [answers, wait, code] of [
    [["refused"], 0, "validation"],
    [[502, 503, 500, 429, 502].map(status => new PlannerFetchError(`HTTP ${status}`, "http_error", { status })), 65_000, "server_errors"],
  ] as const) {
    fate = [...answers];
    let app = await open(true);
    void app.submitReviewDecision("ticket", "plan", approve());
    await settle();
    if (wait) { await settle(wait - 1); expect(app.returned()).toEqual([]); await settle(1); }
    expect(app.waiting()).toEqual([]);
    app.close();
    app = await open(true);
    await settle(60_000);
    expect(app.returned()).toEqual([expect.objectContaining({ command: expect.objectContaining({ message: note }), reason: expect.objectContaining({ code }) })]);
    // An older version sends each entry under this key.
    expect([...stored.keys()].filter(key => key.startsWith("panels:decision-operation:"))).toEqual([]);
    const refused = app.returned()[0].operationId;
    expect(await app.submitReviewDecision("ticket", "plan", approve("corrected"))).toBe("went_through");
    expect(counted.at(-1)).toMatchObject({ message: "corrected" });
    expect(receipts.has(refused) && counted.length > 1).toBe(false);
    expect(app.returned()).toEqual([]);
    app.close(); counted = []; receipts.clear();
  }

  // Decided on the phone in the drop. No card is left, so the sign tells of it until it is closed.
  let app = await open(false);
  await app.submitReviewDecision("ticket", "plan", approve());
  await settle(1);
  app.dropped();
  fate = ["refused"];
  app.connect(true);
  await settle();
  const told = { line: "Your approval came back to you. The proposal was already decided.", action: "Open it" };
  expect(app.sign()?.done).toMatchObject(told);
  app.close();
  app = await open(true);
  expect(app.sign(null)?.done).toMatchObject(told);
  app.sign(null)!.close!();
  expect(app.returned()).toEqual([]);
  expect(app.sign(null)).toBeNull();

  // Two come back, and the page of one is open. The sign tells of the other, and never that all is well.
  const drop = async (...tickets: string[]) => {
    app.connect(false);
    for (const ticket of tickets) await app.submitReviewDecision(ticket, "plan", approve());
    await settle(1);
    app.dropped();
  };
  await drop("ticket", "other");
  fate = ["refused", "refused"];
  app.connect(true);
  await settle();
  const both = app.sign(lost, true, "ticket")!;
  expect(both.done).toMatchObject({ line: "2 decisions came back to you.", action: "Open it" });
  expect(app.sign(both, true, "other")).toBeNull();
  app.forgetReturnedDecisions(() => true);
  await drop("ticket");
  fate = ["refused"];
  app.connect(true);
  await settle();
  expect(app.sign(lost, true, "ticket")).toBeNull();
  // The sidebar does not show the Ticket, so the server says if it waits.
  expect(app.sign(null, "not_shown")).toBeNull();
  await settle();
  expect(app.sign(null, "not_shown")?.done).toMatchObject(told);
  app.forgetReturnedDecisions(() => true);

  // "Went through" needs a decision that this window saw count. Another window can take a refused one.
  await drop("ticket");
  app.connect(true);
  await settle();
  expect(app.sign()?.done?.line).toBe("Your approval went through.");
  await drop("other");
  for (const key of [...stored.keys()]) { stored.delete(key); windows.at(-1)!.deliver(key); }
  app.connect(true);
  await settle(1_000);
  expect(app.sign()).toBeNull();
});

it("keeps a decision through 'update the app', and sends it after the update", async () => {
  fate = [ours(426, "desktop_update_required")];
  const old = await open(true);
  const other = await open(true);
  void old.submitReviewDecision("ticket", "plan", approve());
  await settle(120_000);
  expect(transport.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  expect(old.waiting()).toEqual([expect.objectContaining({ held: true })]);
  old.close(); other.close();
  await open(true);
  await settle();
  expect(counted).toHaveLength(1);
});

it("undoes a decision that no send started for, and never one that can be on its way", async () => {
  const app = await open(false);
  await app.submitReviewDecision("ticket", "plan", approve());
  expect(await app.undoReviewDecision(identity)).toMatchObject({ command: { message: note } });
  app.connect(true);
  await settle();
  expect(counted).toEqual([]);

  // The connection returns as Undo is pressed: the send has the lock first.
  app.connect(false);
  await app.submitReviewDecision("ticket", "plan", approve());
  app.connect(true);
  expect(await app.undoReviewDecision(identity)).toBeNull();
  await settle();
  expect(counted).toHaveLength(1);

  // A send that got no answer can have counted.
  counted = []; receipts.clear(); fate = ["lost_after"];
  void app.submitReviewDecision("ticket", "plan", approve());
  await settle();
  app.connect(false);
  expect(await app.undoReviewDecision(identity)).toBeNull();
  expect(counted).toHaveLength(1);
});

it("gives work back only on a clear refusal of our own server", () => {
  const foreign = (status: number) => new PlannerFetchError(`HTTP ${status}`, "http_error", { status });
  expect(afterFailure(network(), 4)).toEqual({ do: "wait", serverErrors: 4 });
  for (const status of [401, 426]) expect(afterFailure(ours(status), 4)).toEqual({ do: "hold" });
  for (const status of [400, 403, 404, 409, 422]) {
    expect(afterFailure(ours(status), 0)).toEqual({ do: "give_back" });
    expect(afterFailure(foreign(status), 0)).toEqual({ do: "wait", serverErrors: 1 });
  }
  for (const error of [ours(408), ours(429), ours(503), foreign(502), new Error("unreadable")]) {
    expect(afterFailure(error, 3)).toEqual({ do: "wait", serverErrors: 4 });
    expect(afterFailure(error, 4)).toEqual({ do: "give_back" });
  }
  expect([0, 1, 2, 3, 4].map(retryDelay)).toEqual([5_000, 5_000, 10_000, 20_000, 30_000]);
});

it("never swaps the note or the choice of a decision that waits", async () => {
  const app = await open(false);
  await app.submitReviewDecision("ticket", "plan", approve());
  await expect(app.submitReviewDecision("ticket", "plan", approve("changed"))).rejects.toThrow("already waits");
  await expect(app.submitReviewDecision("ticket", "plan", { ...approve(), action: "send_back" })).rejects.toThrow("already waits");
  app.connect(true);
  await settle();
  expect(counted).toEqual([expect.objectContaining({ message: note })]);
});

it("does not take an answer for a receipt unless every part names this decision", async () => {
  const app = await open(false);
  await app.submitReviewDecision("ticket", "plan", approve());
  await settle(1);
  const saved = app.waiting()[0];
  const receipt = { operation_id: saved.operationId, ticket_id: "ticket", decision: "approve", field: "plan", proposal_id: 2, created_at: 1,
    outcome: "applied", error: null,
    transition: { stage: "s", ceiling: "s", ceiling_holder: { kind: "owner", id: "owner" }, ticket_status: "agent_owned", proposal_id: 3 } };
  expect(app.validateDecisionResponse({ receipt_contract: 1, receipt }, saved, false)).toEqual(receipt);
  for (const change of [{ operation_id: "other" }, { ticket_id: "other" }, { decision: "send_back" }, { field: "brief" }, { proposal_id: 3 }, { transition: null }, { error: { code: "oops", message: "bad" } }])
    expect(() => app.validateDecisionResponse({ receipt_contract: 1, receipt: { ...receipt, ...change } }, saved, false)).toThrow("unconfirmed");
  for (const answer of [{}, { receipt_contract: 2, receipt: null }]) expect(() => app.validateDecisionResponse(answer, saved, true)).toThrow("unconfirmed");
  expect(() => app.validateDecisionResponse({ receipt_contract: 1, receipt: null }, saved, false)).toThrow("unconfirmed");
});

it("says so when a decision cannot be saved, sends nothing, and writes nothing after this browser was removed", async () => {
  // The home answers "device removed", and the browser erases itself before the answer gets here.
  const removed = await open(true);
  const { deviceRemoved } = await import("../src/lib/deviceRemoval");
  transport.mockImplementationOnce(() => { deviceRemoved(); stored.clear(); return Promise.reject(ours(410, "device_removed")); });
  void removed.submitReviewDecision("ticket", "plan", approve());
  await settle(60_000);
  expect(transport).toHaveBeenCalledOnce();
  expect(stored.size).toBe(0);
  removed.close();
  transport.mockClear();

  const app = await open(true);
  window.localStorage.setItem = () => { throw new Error("full"); };
  await expect(app.submitReviewDecision("ticket", "plan", approve())).rejects.toThrow("Browser storage");
  vi.stubGlobal("navigator", {});
  await expect(app.submitReviewDecision("ticket", "plan", approve())).rejects.toThrow("across tabs");
  expect(transport).not.toHaveBeenCalled();
});

// Gap: the files of a decision lived in the storage of one tab, so a restart or a second window
// found the decision without them.
it("sends the files of a decision after a restart, and gives them back with a refused one", async () => {
  const file = { piece: "attachment_upload" as const, upload_id: "upload-1" };
  const withFile: ReviewDecision = { action: "send_back", body: { proposal_id: 2, message: "See this.", attachments: [file] } };
  const closed = await open(false);
  await closed.submitReviewDecision("ticket", "plan", withFile);
  closed.close();
  fate = ["refused"];
  const app = await open(true);
  await settle();
  expect(app.returned()).toHaveLength(1);
  expect(await app.decisionAttachments(app.returned()[0])).toEqual([file]);
  expect(await app.submitReviewDecision("ticket", "plan", withFile)).toBe("went_through");
  expect(counted).toEqual([expect.objectContaining({ attachments: [file] })]);
  expect(stored.size).toBe(0);
});
