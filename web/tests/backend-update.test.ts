// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/svelte-query";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import BackendSettings from "../src/components/settings/BackendSettings.svelte";
import { queries } from "../src/lib/queryCatalogue";
import { readiness } from "./support/backendReadiness";
import { DRIVERS } from "./support/drivers";

// Risk: the row hides a working updater or sends the click to the home after a machine switch.
it("updates only the selected machine even for current and unknown versions", async () => {
  // happy-dom lacks the native popover methods used by the machine menu.
  Object.assign(HTMLElement.prototype, { showPopover() {}, hidePopover() {} });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(queries.drivers().queryKey, { drivers: [...DRIVERS], default_backend_instance_id: "codex" });
  const machines = [
    { machine_id: "home", name: "Home", is_home: true, available: true },
    { machine_id: "mac", name: "Studio", is_home: false, available: true }
  ];
  const writes: string[] = [];
  const program = { backend_key: "claude", name: "Claude", state: "failed", result: "Could not update", step: "The disk is full.", retry_id: "one" };
  const homeStatus = (change: object) => ({ attempt: { attempt_id: "attempt" },
    agent_programs: [{ machine_id: "home", name: "Home", state: "done", programs: [{ ...program, ...change }] }] });
  let status = homeStatus({});
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const url = new URL(path, "https://panels.test");
    if (url.pathname === "/api/machines") return Response.json({ machines });
    if (url.pathname.startsWith("/api/updates")) {
      if (init?.method === "POST") writes.push(`POST ${path}`);
      return Response.json(status);
    }
    if (url.pathname === "/api/agent-accounts") return Response.json({ accounts: [], removed_accounts: [] });
    const id = url.searchParams.get("machine_id");
    if (init?.method && init.method !== "GET") {
      writes.push(`${init.method} ${path}`);
      if (init.method === "DELETE") return Response.json({ outcome: "cancelled" });
      if (id === "mac") return Response.json({ outcome: "queued", update_id: "job", workers: 1, detail: "Waiting" });
      return Response.json({ outcome: "succeeded", detail: "Done", output_tail: "" });
    }
    const current = { latest_version: "1", update_available: false, update_command: "synthetic update" };
    return Response.json({ backends: [
      { backend_key: "codex", installed: true, version: "1", readiness: readiness(),
        update_advisory: id === "home" ? current : { ...current, latest_version: null } },
      { backend_key: "claude", installed: true, version: "1", readiness: readiness(),
        update_advisory: id === "home" ? { ...current, latest_version: "2", update_available: true }
          : { ...current, update_command: null } },
      { backend_key: "missing", installed: false, readiness: readiness("unknown", "Missing is not installed."), diagnoses: [], update_advisory: current }
    ] });
  });
  const app = mount(QueryClientProvider, { target: document.body, props: {
    client, children: createRawSnippet(() => ({ render: () => "<div></div>", setup: target => {
      const page = mount(BackendSettings, { target });
      return () => { void unmount(page); };
    } }))
  } });
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  try {
    await expect.poll(() => button("Update Codex on Home")?.disabled).toBe(false);
    expect(document.body.textContent).toContain("up to date");
    // Risk: a failed update of the home has no reason here, or its new try goes to another place.
    await expect.poll(() => document.body.textContent).toContain("Claude update failed on Home. The disk is full.");
    button("Try the Claude update again on Home")!.click();
    flushSync();
    await expect.poll(() => button("Update Claude on Home")?.disabled).toBe(true);
    expect(document.body.textContent).not.toContain("The disk is full.");
    expect(writes.splice(0)).toEqual(["POST /api/updates/attempts/attempt/programs/one/retry"]);
    status = homeStatus({ state: "updated", step: undefined, retry_id: undefined });
    await client.refetchQueries({ queryKey: ["updates"] });
    await expect.poll(() => button("Update Claude on Home")?.disabled).toBe(false);
    button("Update Codex on Home")!.click();
    flushSync();
    expect(button("Update Codex on Home")?.disabled).toBe(true);
    await expect.poll(() => button("Update Codex on Home")?.disabled).toBe(false);
    const update = "/api/conversation/backends/codex/update";
    expect(writes).toEqual([`POST ${update}?machine_id=home`]);

    button("Machine: Home")!.click();
    flushSync();
    Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
      .find(item => item.textContent.trim() === "Studio")!.click();
    await expect.poll(() => button("Update Codex on Studio")?.disabled).toBe(false);
    expect(document.body.textContent).toContain("latest version unavailable.");
    expect(document.querySelectorAll('[aria-label^="Update "]')).toHaveLength(1);
    button("Update Codex on Studio")!.click();
    await expect.poll(() => button("Cancel Codex update on Studio")).toBeTruthy();
    button("Cancel Codex update on Studio")!.click();
    await expect.poll(() => button("Update Codex on Studio")?.disabled).toBe(false);
    expect(writes).toEqual([
      `POST ${update}?machine_id=home`,
      `POST ${update}?machine_id=mac`,
      `DELETE ${update}/job?machine_id=mac`
    ]);
  } finally {
    await unmount(app);
    client.clear();
    Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
    Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
  }
});
