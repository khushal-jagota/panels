import { describe, expect, it } from "vitest";
import { joinedMachine } from "../src/lib/homeSetup/address";
import { parseShellDestination } from "../src/lib/shellDestination";

describe("persistent shell addresses", () => {
  it.each([
    ["#/config/chief-of-staff", "#/settings/agents/chief-of-staff", "settings", { section: "agents", detail: "chief-of-staff", chosen: "true" }],
    ["#/settings/backends", "#/settings/backends", "settings", { section: "backends", chosen: "true" }],
    ["#/settings", "#/settings", "settings", { section: "notifications" }],
    ["#/vps", "#/settings/diagnostics", "settings", { section: "diagnostics", chosen: "true" }],
    ["#/backends/cost", "#/settings/usage/cost", "settings", { section: "usage", detail: "cost", chosen: "true" }],
    ["#/workspace/utility/usage/tokens", "#/settings/usage/tokens", "settings", { section: "usage", detail: "tokens", chosen: "true" }],
  ])("normalizes %s without losing its selection", (input, hash, name, params) => {
    const destination = parseShellDestination(input);
    expect(destination).toMatchObject({ hash, name, params });
    expect(parseShellDestination(destination.hash)).toEqual(destination);
  });

  // Risk: a Mac that joins the home comes back to the app, and the person never sees its agents.
  it("reads the machine of a setup address before the page of The Boss takes its place", () => {
    expect(joinedMachine("#/setup/agents?machine=m_1")).toBe("m_1");
    expect(joinedMachine("#/setup/model")).toBeNull();
    for (const address of ["#/setup/agents?machine=m_1", "#/setup/model"])
      expect(parseShellDestination(address).hash).toBe("#/workspace/chief-of-staff");
  });

  // Risk: a new key draws the page again. A tab of Usage then forgets the period and the filter.
  it("changes Settings detail keys, but keeps one key for the tabs of Usage", () => {
    const usage = ["", "/tokens", "/cost", "/limits"].map(tab => parseShellDestination("#/settings/usage" + tab).key);
    expect(new Set(usage).size).toBe(1);
    expect(parseShellDestination("#/settings/agents/chief-of-staff").key)
      .not.toBe(parseShellDestination("#/settings/workers/coding").key);
  });

  it("preserves preview and workspace open-file query state", () => {
    const query = "?source=ticket&ticket=t_00000001&path=artifacts%2Freport.html";
    expect(parseShellDestination("#/preview" + query)).toMatchObject({ name: "preview", hash: "#/preview" + query });
    const input = "#/workspace/t_00000001" + query;
    expect(parseShellDestination(input)).toMatchObject({ name: "workspace", hash: input, workspace: { openFile: { kind: "ticket-file", ticketId: "t_00000001", path: "artifacts/report.html" } } });
  });

  // Risk: another day of the same series draws the page again, and half-typed words are lost.
  it("keeps one page for the parts of a thing, and leaves a Ticket on its own page", () => {
    const whole = parseShellDestination("#/calendar/event/ev_1"), day = parseShellDestination("#/calendar/event/ev_1?at=2027-01-05");
    expect(day).toMatchObject({ name: "thing", thing: { kind: "event", id: "ev_1", part: "2027-01-05" }, key: whole.key });
    expect(parseShellDestination("#/workspace/t_00000001").name).toBe("workspace");
  });

  // Risk: a label is no thing, so its screen shows "no such screen" or opens the first page.
  it("opens all pages with one label at an address of the notebook", () => {
    expect(parseShellDestination("#/docs/label/l_1")).toMatchObject({ name: "docs", params: { label: "l_1" } });
    expect(parseShellDestination("#/docs").params).toEqual({});
  });

  it.each(["#/settings/unknown", "#/settings/config/unknown", "#/backends/config/unknown", "#/vps/unknown", "#/review/unknown", "#/day/2026-07-29", "#/sprint", "#/feedback", "#/workspace/utility/feedback", "#/dev", "#/dev/goal-components", "#/dev/conversation", "#/dev/file-preview-gallery", "#/dev/goal-components/unknown"])("keeps an unavailable destination explicit: %s", hash => {
    expect(parseShellDestination(hash).name).toBe("unknown");
  });
});
