import { render } from "svelte/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { WorkerTypeManifest, WorkerTypesResponse } from "../src/lib/lifecycle";
import type { WorkersResponse } from "../src/lib/types";
import { scriptUsage } from "../src/lib/settings/automation";
import ScheduleSettings from "../src/components/settings/ScheduleSettings.svelte";
import WorkerSettings from "../src/components/settings/WorkerSettings.svelte";

// Risk: the list shows a stage count that it did not read.
const reads = vi.hoisted(() => new Map<string, { data?: unknown; error: unknown; isFetching: boolean; isError?: boolean }>());

vi.mock("@tanstack/svelte-query", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tanstack/svelte-query")>(),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  createQuery: (options: () => { queryKey: readonly unknown[] }) =>
    reads.get(JSON.stringify(options().queryKey)) ?? { error: null, isFetching: false }
}));

const defaults = { employee_backend: "codex", employee_launch_model: "north-star", employee_launch_reasoning_effort: "high" };
const workers = {
  chief_of_staff: {} as WorkersResponse["chief_of_staff"],
  workers: [
    { worker_type: "research", label: "Research", specialist_skill_name: "panels-worker-research", launch_defaults: defaults },
    { worker_type: "coding", label: "Coding", specialist_skill_name: "panels-worker-coding", launch_defaults: defaults }
  ]
} satisfies WorkersResponse;

function manifest(workerType: string, stageIds: string[]): WorkerTypeManifest {
  return {
    worker_type: workerType, label: workerType,
    stages: stageIds.map((id) => ({ id, label: id, gating_field: null, is_terminal: id === "done", ownership_mode: id === "done" ? null : "worker" })),
    fields: [], advance: {}, ceiling_range: stageIds, default_ceiling: stageIds[0],
    worker_profile_id: `panels-worker-${workerType}`, default_backend: "codex", default_model: null, default_reasoning_effort: null
  };
}

function setManifests(data?: WorkerTypesResponse, error: unknown = null, isFetching = false): void {
  reads.set('["worker-types","supported"]', { data, error, isFetching });
}

function list(): string {
  return render(WorkerSettings, { props: { detail: null } }).body.replace(/<!--[\s\S]*?-->/g, "");
}

beforeEach(() => {
  reads.clear();
  reads.set('["workers"]', { data: workers, error: null, isFetching: false });
});

it("keeps Worker rows through each catalogue state and shows only known stage counts", () => {
  setManifests(undefined, null, true);
  const pending = list();
  expect(pending).toContain('aria-busy="true"');
  expect(pending).not.toContain("Stages unavailable");
  expect(pending).not.toMatch(/0\s+stages/);

  setManifests(undefined, { code: "network", message: "Stage catalogue could not be read." });
  const failed = list();
  expect(failed).toContain("Stage catalogue could not be read.");
  expect(failed).toContain('href="#/settings/workers/coding"');
  expect(failed).toContain("Stages unavailable");
  expect(failed).not.toMatch(/0\s+stages/);

  setManifests({ worker_types: [manifest("coding", ["brief", "review", "done"]), manifest("research", ["done"])] });
  const loaded = list();
  expect(loaded.indexOf("Coding")).toBeLessThan(loaded.indexOf("Research"));
  expect(loaded).toMatch(/3\s+stages/);
  expect(loaded).toMatch(/1\s+stage\b/);
  expect(loaded).toContain('href="#/settings/workers/coding"');
  expect(loaded).toContain('data-settings-row="workers:research"');
  const text = loaded.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  expect(text).toContain("Coding 3 stages North Star high");
  expect(text).toContain("Research 1 stage North Star high");

  setManifests({ worker_types: [manifest("coding", ["brief", "done"])] }, new Error("Refresh refused"));
  expect(list()).toMatch(/2\s+stages/);
});

it("shows schedule results, the empty list and a read error with retry", () => {
  const page = (data?: unknown, error: unknown = null, groups: unknown[] = []) => {
    reads.set('["schedules"]', { data, error, isError: !!error, isFetching: false });
    reads.set('["watches"]', { data: { groups, reads: [] }, error: null, isFetching: false });
    return render(ScheduleSettings).body.replace(/<!--[\s\S]*?-->/g, "");
  };
  const rows = page([{ manager_id: "garden", manager: "Garden", schedules: [{
    name: "Water beds", kind: "wake", timing: { zone: "UTC", times: ["08:00"], repeat: { daily: true } },
    manager_state: "archived", next_at: 86400, last_at: 0, result: "failed", reason: "Machine unavailable."
  }] }]);
  expect(rows).toContain("Garden");
  expect(rows).toContain("Water beds");
  expect(rows).toContain("Daily at 08:00, UTC. The Manager is archived. Restore it to resume schedules.");
  expect(rows).toContain("Failed");
  expect(rows).toContain('aria-label="Details for Water beds"');
  const manager = { manager_id: "garden", manager: "Garden" };
  const timing = { zone: "Europe/London", times: ["08:00", "18:00"], repeat: { daily: true } };
  const script = {
    name: "Water beds", owner: "manager", services: [], on: false, every_seconds: 300, off_by: "owner", off_at: 20,
    last_at: 10, last_good_at: 10, news: "woke", news_at: 10, broken: null, waits_until: null
  };
  const combined = page([{ ...manager,
    schedules: [
      { id: "n", kind: "wake", name: "Water beds", paused: true, timing, last_at: 0, result: "sent", next_at: null },
      { id: "w", kind: "ticket", name: "Count seeds", paused: false, timing, last_at: 10, result: "created", next_at: 30 },
      { id: "p", kind: "wake", name: "Plant roses", paused: true, timing: { zone: "UTC", times: ["10:00"], repeat: { once: "2020-05-01" } }, last_at: null, next_at: null }
    ],
    charts: [{ id: "c", name: "Water beds", zone: "UTC", local_time: "07:00", revision: 3, on: true, last_at: 10, result: "No reading", failed: true }]
  }], null, [{ ...manager, scripts: [
    { ...script, id: "s", usage: { calls: 1, models: ["Haiku"], account: "Home Sample account", cost_usd: 0.001 } },
    { ...script, id: "done", name: "Finished", completed_at: 10, usage: { calls: 0, models: [], cost_usd: null } },
    { ...script, id: "failed", timing: { zone: "UTC", times: ["11:00"], repeat: { once: "2020-05-01" } }, broken: { since: 10, reason: "Timed out.", told_at: null }, usage: { calls: 1, models: ["Haiku"], account: "Home Sample account", cost_usd: null } }
  ] }]);
  for (const id of ["script:s", "wake:n", "ticket:w", "chart:c"]) expect(combined).toContain(`data-settings-row="${id}"`);
  expect(combined).toContain("Note sent");
  expect(combined).toContain("Worker created");
  expect(combined).toContain("2020-05-01 at 10:00, UTC");
  expect(combined).toContain('aria-label="Edit Plant roses"');
  expect(combined).toContain("turning this on skips the run");
  expect(combined).toContain("Daily at 07:00, UTC");
  expect(combined).toContain("No reading");
  expect(combined).toContain("Woke the Manager");
  expect(combined).toContain("~0.1¢");
  expect(combined.replace(/<!--.*?-->/g, "")).toMatch(/2020-05-01 at 11:00, UTC\. <span class="broken[^"]*">Broken<\/span>/);
  expect(combined).toContain("set a new date before turning this on");
  expect(combined).toContain("Daily at 08:00 and 18:00, London");
  expect(combined).not.toMatch(/·|0¢|Price unknown|model call|1 call|Haiku|Home Sample account/);
  expect(scriptUsage({ calls: 1, models: ["Haiku"], account: "Home Sample account", cost_usd: 0.001 })).toBe("1 call, Haiku, Home Sample account.");
  expect(scriptUsage({ calls: 0, models: [], cost_usd: 0 })).toBe("No model call.");
  expect(combined).toContain("Done.");
  expect(combined).not.toContain('aria-label="Edit Finished"');
  expect(combined.match(/role="switch"/g)).toHaveLength(6);
  expect(page([])).toContain("No schedules are set up.");
  const failed = page(undefined, new Error("Cannot read schedules"));
  expect(failed).toContain("Cannot read schedules");
  expect(failed).toContain("Retry");
});
