// @vitest-environment happy-dom
import { readiness } from "./support/backendReadiness";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { machineLogin } from "../src/lib/conversation/backendSignIn";
import type { BackendSnapshot } from "../src/lib/conversation/wire";
import { queries } from "../src/lib/queryCatalogue";
import { queryClient } from "../src/lib/queryClient";
import { refreshScreen, stopScreenRefresh } from "../src/lib/resourceVersions/refresh";
import type { TicketDetail } from "../src/lib/types";
import BriefConfiguration from "./fixtures/BriefConfigurationWithQueryClient.svelte";
import { DRIVERS } from "./support/drivers";

const card = (more: Partial<BackendSnapshot> = {}): BackendSnapshot => ({
  backend_key: "opencode", installed: true, readiness: readiness(), executable_path: null, version: null, identity: null,
  available_models: ["saved", "other"].map((model_id) => ({ model_id, display_name: model_id === "saved" ? "Saved" : "Other", enabled: true, option_descriptors: [] })),
  default_model_id: "other", reasoning_effort_options: [], cached_usage: null, update_advisory: null, diagnoses: [], ...more
});
const withLevels = [{ ...card().available_models[0]!, option_descriptors: [{ type: "select" as const, id: "reasoning_effort",
  label: "Reasoning", role: "reasoning" as const, options: [{ id: "high", label: "high" }] }] }, card().available_models[1]!];
const ticket = (id: string, machine_id?: string) => ({ id, machine_id, employee_backend: "opencode",
  employee_launch_model: "saved", employee_launch_reasoning_effort: "high" }) as unknown as TicketDetail;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>((done) => { resolve = done; }), resolve };
}
const refused = () => json({ detail: "private path /srv/x" }, 500);
const workspace = (id: string) => json({ key: `/api/tickets/${id}/conversation/start-values`, epoch: "e", revision: "1",
  body: { workspace_folder: `/work/${id}`, workspace_path_policy: "synthetic" } });
const models = (id: string, value = card()) => json({ key: `/api/conversation/backends?ticket_id=${id}`, epoch: "e", revision: String(revision), body: { backends: [value] } });

let revision = 1;
let calls: string[];
let answerWorkspace: (id: string) => Response | Promise<Response>;
let answerModels: (id: string) => Response | Promise<Response>;
let app: ReturnType<typeof mount> | undefined;
let shown: { detail: TicketDetail };
beforeEach(() => {
  calls = [];
  revision = 1;
  answerWorkspace = workspace;
  answerModels = (id) => models(id);
  Object.assign(HTMLElement.prototype, { showPopover() {}, hidePopover() {},
    animate: () => ({ finished: Promise.resolve(), cancel() {} }) });
  vi.stubGlobal("fetch", async (input: string | Request, init?: RequestInit) => {
    const url = decodeURIComponent(typeof input === "string" ? input : input.url);
    if (init?.method === "PUT") calls.push("save");
    const asked = /resource-versions\?keys=(.*)$/.exec(url);
    if (asked) {
      calls.push("revisions");
      return json({ epoch: "e", resources: (JSON.parse(asked[1]!) as string[]).map((key) => ({ key, revision: key.includes("backends") ? String(revision) : "1" })) });
    }
    const start = /tickets\/(t_\w+)\/conversation\/start-values/.exec(url);
    if (start) { calls.push(`workspace ${start[1]}`); return answerWorkspace(start[1]!); }
    if (url.includes("/conversation/backends")) {
      const id = JSON.parse(String(init?.body)).ticket_id as string;
      calls.push(`models ${id}${url.includes("refresh=true") ? " refresh" : ""}`);
      return answerModels(id);
    }
    return new Promise<Response>(() => {});
  });
  queryClient.setQueryData(queries.drivers().queryKey, { drivers: [...DRIVERS], default_backend_instance_id: "claude" });
});
afterEach(async () => {
  expect(calls).not.toContain("save");
  if (app) await unmount(app);
  app = undefined;
  stopScreenRefresh();
  queryClient.clear();
  vi.unstubAllGlobals();
});
function open(detail: TicketDetail) {
  const current = $state({ detail });
  shown = current;
  app = mount(BriefConfiguration, { target: document.body, props: { ticket: shown } });
  flushSync();
}
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const retry = () => find<HTMLButtonElement>("[data-employee-configuration-retry]");
const problem = () => find("[data-employee-configuration-error]")?.textContent ?? "";
const face = () => find(".model-picker-face")!.textContent;
const choices = () => [...document.querySelectorAll("[data-conversation-picker-choice]")].map((row) => row.getAttribute("data-conversation-picker-choice"));
const foot = () => find("[data-conversation-picker-feedback]")?.textContent ?? "";
const settles = (check: () => void) => vi.waitFor(() => { flushSync(); check(); }, { timeout: 1_800, interval: 10 });

// Risk: the workspace read fails, and the Brief shows no reason and no way to try again.
it("gives a reason and a Retry when the workspace read fails, and then reads both in order", async () => {
  answerWorkspace = refused;
  open(ticket("t_1"));
  await settles(() => expect(problem()).toContain("Could not read the model."));
  expect(document.body.textContent).not.toContain("private path");
  expect(calls).toEqual(["workspace t_1", "workspace t_1"]);
  expect(face()).toContain("Saved high");

  calls = [];
  retry()!.click();
  await settles(() => expect(find("[data-employee-configuration-loading]")?.dataset.employeeConfigurationLoading).toBe("true"));
  await settles(() => { expect(calls).toEqual(["workspace t_1"]); expect(retry()!.disabled).toBe(false); });
  expect(problem()).toContain("Could not read the model.");

  // The workspace is back, but its models are not: the reason of that read shows, with the same Retry.
  calls = [];
  answerWorkspace = workspace;
  answerModels = () => json({ detail: "The selected machine is unavailable." }, 503);
  retry()!.click();
  await settles(() => { expect(problem()).toContain("The selected machine is unavailable."); expect(retry()!.disabled).toBe(false); });
  expect(calls.slice(0, 2)).toEqual(["workspace t_1", "models t_1"]);

  answerModels = (id) => models(id, card({ available_models: withLevels }));
  retry()!.click();
  await settles(() => expect(problem()).toBe(""));
  find("[data-conversation-picker-trigger]")!.click();
  await settles(() => expect(choices()).toEqual(["saved", "other"]));
  expect(face()).toContain("Saved high");
});

// Risk: a Retry that ends after a switch puts the models of one Ticket or machine on another.
async function lateRetryStaysWithItsTicket() {
  answerWorkspace = refused;
  open(ticket("t_1", "m_1"));
  await settles(() => expect(retry()).not.toBeNull());
  const late = deferred<Response>();
  answerWorkspace = (id) => id === "t_1" ? late.promise : workspace(id);
  answerModels = (id) => models(id, card({ available_models: [{ model_id: `of-${id}`, display_name: id, enabled: true, option_descriptors: [] }] }));
  retry()!.click();
  await settles(() => expect(calls.filter((call) => call === "workspace t_1")).toHaveLength(3));
  shown.detail = ticket("t_2", "m_2");
  await settles(() => expect(calls).toContain("models t_2"));
  late.resolve(workspace("t_1"));
  find("[data-conversation-picker-trigger]")!.click();
  await settles(() => expect(choices()).toEqual(["of-t_2"]));
  expect(calls).not.toContain("models t_1");
  expect(problem()).toBe("");
}

// Risk: a slow or an older workspace, or an empty list, passes for a failed read.
async function slowOldAndEmptyReads() {
  const slow = deferred<Response>();
  answerWorkspace = () => slow.promise;
  answerModels = (id) => models(id, card({ available_models: [], readiness: readiness("unknown", "OpenCode offered no models.") }));
  open(ticket("t_1"));
  await settles(() => expect(calls).toEqual(["workspace t_1"]));
  expect(problem()).toBe("");
  slow.resolve(workspace("t_1"));
  find("[data-conversation-picker-trigger]")!.click();
  await settles(() => expect(foot()).toBe("OpenCode offered no models."));
  expect(retry()).toBeNull();

  queryClient.setQueryData(queries.ticketConversationStartValues("t_2").queryKey,
    { body: { workspace_folder: "/work/t_2", workspace_path_policy: "synthetic" }, epoch: "e", revision: "1", decodedBytes: 0 } as never, { updatedAt: 1 });
  answerWorkspace = refused;
  shown.detail = ticket("t_2");
  await settles(() => expect(calls).toContain("models t_2"));
  await settles(() => expect(calls.filter((call) => call === "workspace t_2")).toHaveLength(2));
  expect(problem()).toBe("");
}

// Risk: the levels that arrive in an open picker change or save the choice, or a list that is
// still being read warns as if it had failed.
it("shows the names and then their levels in an open picker, with one warning after a gap", async () => {
  answerModels = (id) => models(id, card({ model_read: "pending" }));
  open(ticket("t_1"));
  find("[data-conversation-picker-trigger]")!.click();
  await settles(() => expect(choices()).toEqual(["saved", "other"]));
  expect([face(), foot()]).toEqual(["Saved high", ""]);
  // The home saved a new card: its change signal makes the screen compare revisions and read again.
  const arrives = async (value: BackendSnapshot) => {
    revision += 1;
    answerModels = (id) => models(id, value);
    calls = [];
    void refreshScreen();
    await settles(() => expect(calls).toEqual(["revisions", "models t_1"]));
  };
  await arrives(card({ available_models: [], readiness: readiness("unknown", "Loading models…") }));
  await settles(() => expect(foot()).toBe("Loading models…"));
  await arrives(card({ model_read: "levels_missing", reasoning_effort_options: ["high"], available_models: withLevels }));
  await settles(() => expect(foot()).toBe("Opencode could not read every model."));
  expect(find("[data-conversation-picker-reasoning]")).not.toBeNull();
  expect(face()).toBe("Saved high");
  // Model results never establish login. A readiness change must not save the default.
  const login = (more: Partial<BackendSnapshot>) => machineLogin(card(more)).state;
  const identity = (status: "unknown" | "unauthenticated") =>
    ({ status, account_label: null, detail: null });
  expect(login({ model_read: "levels_missing" })).toBe("unknown");
  const signedOut = readiness("signed_out", "Opencode is not signed in.");
  expect(login({ readiness: readiness("future") })).toBe("unknown");
  await arrives(card({ readiness: signedOut }));
  await settles(() => expect(foot()).toBe(signedOut.reason));
  expect(face()).toBe("Saved high");
  expect(choices()).toEqual(["saved", "other"]);
  expect(find("[data-conversation-picker-choice]")?.hasAttribute("disabled")).toBe(true);
  expect(calls).not.toContain("save");
  expect(login({ model_read: "model_refused", diagnoses: ["OpenCode could not read every model."] })).toBe("unknown");
  expect(login({ available_models: [] })).toBe("unknown");
  expect(login({ model_read: "levels_missing", identity: identity("unknown") })).toBe("unknown");
  expect(login({ model_read: "levels_missing", readiness: signedOut, identity: identity("unauthenticated") })).toBe("out");
  // An older machine can say less without this field, and that is no warning.
  await arrives(card());
  await settles(() => expect(foot()).toBe(""));
});

it("keeps each read with its own Ticket, and tells a slow, old or empty one from a failure", async () => {
  await lateRetryStaysWithItsTicket();
  await unmount(app!);
  app = undefined;
  queryClient.removeQueries({ queryKey: ["ticket"] });
  expect(calls).not.toContain("save");
  calls = [];
  await slowOldAndEmptyReads();
}, 10_000);
