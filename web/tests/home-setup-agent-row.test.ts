// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import { queries } from "../src/lib/queryCatalogue";
import { queryClient } from "../src/lib/queryClient";
import HomeSetup from "./fixtures/HomeSetupWithQueryClient.svelte";
import { DRIVERS } from "./support/drivers";
import { agentRow } from "../src/lib/homeSetup/agentRow";
import type { BackendSnapshot } from "../src/lib/conversation/wire";
import type { DriverPresentation } from "../src/lib/drivers/contracts";

// Risk: a new person is stopped at the first page, because an agent that can answer looks signed
// out, or one that cannot answer looks ready.
const driver = { driver_kind: "one", label: "One" } as DriverPresentation;
const card = (facts: Partial<BackendSnapshot>) => ({
  installed: true, identity: null, available_models: [], diagnoses: [], can_sign_in: true, ...facts,
}) as unknown as BackendSnapshot;
const models = [{ model_id: "m" }] as BackendSnapshot["available_models"];
const login = (status: string, detail: string | null = null) => ({ status, detail }) as BackendSnapshot["identity"];

it.each([
  ["a warning beside a working model", card({ available_models: models, identity: login("authenticated"), diagnoses: ["Some levels are missing."] }), { state: "ready", problem: null }],
  ["missing levels beside a working model", card({ available_models: models, identity: login("authenticated"), model_read: "levels_missing" }), { state: "ready", problem: null, warning: "One could not read every model." }],
  ["a refused model beside a working one, with no word about the sign-in", card({ available_models: models, model_read: "model_refused", diagnoses: ["Sign in to use it."] }), { state: "ready", problem: null, warning: "One could not read every model." }],
  ["a model read that still runs", card({ available_models: models, model_read: "pending" }), { state: "ready", problem: null }],
  ["missing levels without a sign-in", card({ available_models: models, identity: login("unauthenticated"), model_read: "levels_missing" }), { state: "sign_in", problem: null }],
  ["a refused read without a usable model", card({ identity: login("authenticated"), model_read: "model_refused", diagnoses: ["No model."] }), { state: "cannot_answer", problem: "No model." }],
  ["an agent whose card names no account", card({ available_models: models }), { state: "ready", problem: null }],
  ["free models without a sign-in", card({ available_models: models, identity: login("unauthenticated") }), { state: "sign_in", problem: null }],
  ["a saved login that is not confirmed", card({ available_models: models, identity: login("unknown", "It expired.") }), { state: "sign_in", problem: null }],
  ["a sign-in without a usable model", card({ identity: login("authenticated"), diagnoses: ["No model."] }), { state: "cannot_answer", problem: "No model." }],
  ["no word about the sign-in, and no models", card({ diagnoses: ["Run its login."] }), { state: "sign_in", problem: "Run its login." }],
  ["a missing agent", card({ installed: false, can_install: true }), { state: "sign_in", problem: null }],
  ["an install that failed", card({ installed: false, can_install: true, install_failure: "The disk is full." }), { state: "install_failed", problem: "The disk is full." }],
])("%s", (_name, snapshot, row) => {
  expect(agentRow(snapshot, driver)).toEqual(row);
});

// Risk: the warning is worked out but not shown, or it takes Ready or Continue away.
it("shows the warning beside a ready agent, and Continue still works", async () => {
  const [codex, claude] = DRIVERS;
  const working = { available_models: models, identity: login("authenticated") };
  let backends = [card({ ...working, backend_key: codex!.driver_kind, model_read: "pending" }), card({ ...working, backend_key: claude!.driver_kind })];
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (input: string | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    if (init?.method === "PUT") sent.push(`${url} ${init.body}`);
    if (!url.includes("/backends")) return new Promise<Response>(() => {});
    return new Response(JSON.stringify({ backends }), { headers: { "content-type": "application/json" } });
  });
  queryClient.setQueryData(queries.drivers().queryKey, { drivers: [...DRIVERS], default_backend_instance_id: "codex" });
  const app = mount(HomeSetup, { target: document.body });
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
    await settles(() => expect(sent).toEqual(['/api/home-setup/agent {"backend_key":"codex"}']));
  } finally {
    await unmount(app);
    queryClient.clear();
    vi.unstubAllGlobals();
  }
});
