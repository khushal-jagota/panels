// @vitest-environment happy-dom
import { readiness } from "./support/backendReadiness";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { queries } from "../src/lib/queryCatalogue";
import { queryClient } from "../src/lib/queryClient";
import ChooseAgents from "./fixtures/ChooseAgentsWithQueryClient.svelte";
import { DRIVERS } from "./support/drivers";
import { AgentWatch, homeAgents } from "../src/lib/homeSetup/agentWatch.svelte";
import { agentRow } from "../src/lib/homeSetup/agentRow";
import type { BackendSnapshot } from "../src/lib/conversation/wire";
import type { DriverPresentation } from "../src/lib/drivers/contracts";

// Risk: a new person is stopped at the first page, because an agent that can answer looks signed
// out, or one that cannot answer looks ready.
const driver = { driver_kind: "one", label: "One" } as DriverPresentation;
const card = (facts: Partial<BackendSnapshot>) => ({
  installed: true, readiness: readiness("unknown", "Unavailable."), identity: null, available_models: [], diagnoses: [], can_sign_in: true, ...facts,
}) as unknown as BackendSnapshot;
const models = [{ model_id: "m" }] as BackendSnapshot["available_models"];

it.each([
  ["a warning beside a working model", card({ available_models: models, readiness: readiness("signed_in"), diagnoses: ["Some levels are missing."] }), { state: "ready", problem: null }],
  ["missing levels beside a working model", card({ available_models: models, readiness: readiness("signed_in"), model_read: "levels_missing" }), { state: "ready", problem: null, warning: "One could not read every model." }],
  ["a refused model beside a working one, with no word about the sign-in", card({ available_models: models, readiness: readiness(), model_read: "model_refused", diagnoses: ["Sign in to use it."] }), { state: "ready", problem: null, warning: "One could not read every model." }],
  ["a model read that still runs", card({ available_models: models, readiness: readiness(), model_read: "pending" }), { state: "ready", problem: null }],
  ["missing levels without a sign-in", card({ available_models: models, readiness: readiness("signed_out", "Sign in."), model_read: "levels_missing" }), { state: "sign_in", problem: null }],
  ["a refused read without a usable model", card({ readiness: readiness("signed_in", "No model."), model_read: "model_refused", diagnoses: ["No model."] }), { state: "cannot_answer", problem: "No model." }],
  ["an agent whose card names no account", card({ available_models: models, readiness: readiness() }), { state: "ready", problem: null }],
  ["free models without a sign-in", card({ available_models: models, readiness: readiness("signed_out", "Sign in.") }), { state: "sign_in", problem: null }],
  ["a saved login that is not confirmed", card({ available_models: models, readiness: readiness("unconfirmed") }), { state: "ready", problem: null }],
  ["a sign-in without a usable model", card({ readiness: readiness("signed_in", "No model."), diagnoses: ["No model."] }), { state: "cannot_answer", problem: "No model." }],
  ["no word about the sign-in, and no models", card({ diagnoses: ["Run its login."] }), { state: "sign_in", problem: "Run its login." }],
  ["a missing agent", card({ installed: false, can_install: true }), { state: "sign_in", problem: null }],
  ["an install that failed", card({ installed: false, can_install: true, install_failure: "The disk is full." }), { state: "install_failed", problem: "The disk is full." }],
])("%s", (_name, snapshot, row) => {
  expect(agentRow(snapshot, driver)).toEqual(row);
});

// Risk: the warning is worked out but not shown, or it takes Ready or Continue away.
it("shows the warning beside a ready agent, and Continue still works", async () => {
  const [codex, claude] = DRIVERS;
  const working = { available_models: models, readiness: readiness("signed_in") };
  let backends = [card({ ...working, backend_key: codex!.driver_kind, model_read: "pending" }), card({ ...working, backend_key: claude!.driver_kind })];
  const onchosen = vi.fn(async () => {});
  vi.stubGlobal("fetch", async (input: string | Request) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.includes("/backends")) return new Promise<Response>(() => {});
    return new Response(JSON.stringify({ backends }), { headers: { "content-type": "application/json" } });
  });
  queryClient.setQueryData(queries.drivers().queryKey, { drivers: [...DRIVERS], default_backend_instance_id: "codex" });
  const app = mount(ChooseAgents, { target: document.body, props: { onchosen } });
  const settles = (check: () => void) => vi.waitFor(() => { flushSync(); check(); });
  const states = () => [...document.querySelectorAll<HTMLElement>("[data-agent]")].map(row => [row.dataset.agent, row.dataset.agentState, row.nextElementSibling?.querySelector("[data-agent-warning]")?.textContent]);
  try {
    await settles(() => expect(states()).toEqual([["codex", "ready", undefined], ["claude", "ready", undefined]]));
    backends = [card({ ...working, backend_key: codex!.driver_kind, model_read: "levels_missing" }), backends[1]!];
    window.dispatchEvent(new Event("focus"));
    await settles(() => expect(states()).toEqual([["codex", "ready", "Codex could not read every model."], ["claude", "ready", undefined]]));
    const next = [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "Continue")!;
    expect(next.disabled).toBe(false);
    next.click();
    expect(onchosen).toHaveBeenCalledOnce();

    // Setup can finish while the same machine still has an older forced read in flight.
    const watch = new AgentWatch("second");
    let resolve!: (value: Response) => void;
    const previous = new Promise<Response>(done => { resolve = done; });
    const fetch = vi.fn().mockReturnValueOnce(previous).mockResolvedValueOnce(
      new Response(JSON.stringify({ backends }), { headers: { "content-type": "application/json" } })
    );
    vi.stubGlobal("fetch", fetch);
    const late = watch.read(true);
    await watch.read(true);
    resolve(new Response(JSON.stringify({ backends: [] })));
    await late;
    expect(watch.cards).toEqual(backends);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url] of fetch.mock.calls) {
      expect(url).toContain("machine_id=second");
      expect(url).toContain("refresh=true");
    }
    watch.stop();
  } finally {
    await unmount(app);
    queryClient.clear();
    vi.unstubAllGlobals();
  }
});

// Risk: an install fails behind the closed line, and the person never learns of it.
it("keeps an install that runs or failed above the line, and those that a person installs last", async () => {
  const agent = (key: string, facts: Partial<DriverPresentation> = {}) => ({ ...DRIVERS[0]!, driver_kind: key, label: key, ...facts });
  const missing = (key: string, facts: Partial<BackendSnapshot> = {}) => card({ backend_key: key, installed: false, can_install: true, ...facts });
  const drivers = [agent("by_person", { installed_by_person: { how: "", page: "" } }), agent("other"), agent("failed"), agent("runs"), agent("ready"), agent("first", { first_in_setup: true })];
  const backends = [
    missing("by_person", { can_install: false }), missing("other"), missing("failed", { install_failure: "The disk is full." }),
    missing("runs", { pending_update: { outcome: "queued", update_id: "u" } as BackendSnapshot["pending_update"] }),
    card({ backend_key: "ready", available_models: models, readiness: readiness("signed_in") }), missing("first"),
  ];
  vi.stubGlobal("fetch", async (input: string | Request) => (typeof input === "string" ? input : input.url).includes("/backends")
    ? new Response(JSON.stringify({ backends }), { headers: { "content-type": "application/json" } }) : new Promise<Response>(() => {}));
  queryClient.setQueryData(queries.drivers().queryKey, { drivers, default_backend_instance_id: "codex" });
  const app = mount(ChooseAgents, { target: document.body, props: { onchosen: async () => {} } });
  const keys = (rows: Iterable<HTMLElement>) => [...rows].map(row => row.dataset.agent);
  try {
    await vi.waitFor(() => { flushSync(); expect(document.querySelector("[aria-controls]")).not.toBeNull(); });
    const line = document.querySelector<HTMLButtonElement>("[aria-controls]")!;
    const behind = document.getElementById(line.getAttribute("aria-controls")!)!;
    const all = keys(document.querySelectorAll<HTMLElement>("[data-agent]"));
    expect(all).toEqual(["ready", "first", "failed", "runs", "other", "by_person"]);
    expect(keys(behind.querySelectorAll<HTMLElement>("[data-agent]"))).toEqual(["other", "by_person"]);
    expect([line.textContent, line.getAttribute("aria-expanded"), behind.inert]).toEqual(["2 more agents", "false", true]);
    line.click();
    flushSync();
    expect([line.getAttribute("aria-expanded"), behind.inert]).toEqual(["true", false]);
  } finally {
    await unmount(app);
    homeAgents.stop();
    queryClient.clear();
    vi.unstubAllGlobals();
  }
});
