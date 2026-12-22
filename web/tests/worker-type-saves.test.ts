import { expect, it } from "vitest";
import { PlannerFetchError } from "../src/lib/api";
import { applyChange, same } from "../src/lib/settings/workflowEdits";
import { WorkflowSaves } from "../src/lib/settings/workflowSaves.svelte";
import type { WorkerTypeRecord } from "../src/lib/types";

// Risk: the page saves each change by itself, and a fault here loses text that a person typed or
// writes over the text of somebody else.

const stage = (id: string, label: string, instructions = "") =>
  ({ id: `needs_${id}`, label, gating_field: id, is_terminal: false, ownership_mode: "worker" as const, instructions });
const start = (): WorkerTypeRecord => ({
  worker_type: "sample", label: "Sample", guidance: "All",
  stages: [stage("brief", "Brief"), stage("plan", "Plan", "Plan text"), stage("build", "Build", "Build text"),
    { id: "done", label: "Done", gating_field: null, is_terminal: true, ownership_mode: null }],
  fields: [{ id: "brief", label: "Brief" }, { id: "plan", label: "Plan" }, { id: "build", label: "Build" }],
  profile: { specialist_skill: "s", default_model: "", default_reasoning_effort: null, toolset_profile: "default", default_backend: "codex" }
});
const settle = async () => { for (let turn = 0; turn < 60; turn += 1) await null; };
const PLAN = "needs_plan", BUILD = "needs_build";
const noAnswer = () => new PlannerFetchError("no answer", "timeout");

/** A server with the check of the real one: it refuses a save that did not start from its record. */
function home() {
  const server = {
    stored: start(), sends: 0, most: 0, open: 0,
    /** What happens to the next saves: "lost" stores the record and gives no answer. */
    next: [] as ("fail" | "lost" | "refuse")[],
    gate: null as Promise<void> | null
  };
  const door = {
    async save(record: WorkerTypeRecord, from: WorkerTypeRecord) {
      server.sends += 1; server.open += 1; server.most = Math.max(server.most, server.open);
      await (server.gate ?? null);
      server.open -= 1;
      const fault = server.next.shift();
      if (fault === "fail") throw noAnswer();
      if (fault === "refuse") throw new PlannerFetchError("not valid", "validation");
      if (!same(from, server.stored)) throw new PlannerFetchError("old", "revision_conflict");
      server.stored = structuredClone(record);
      if (fault === "lost") throw noAnswer();
      return structuredClone(record);
    },
    read: async () => structuredClone(server.stored)
  };
  const page = new WorkflowSaves(start(), door);
  const text = (id: string) => server.stored.stages.find((item) => item.id === id)?.instructions;
  const shown = (id: string) => page.shown.stages.find((item) => item.id === id)?.instructions;
  const elsewhere = (change: Parameters<typeof applyChange>[1]) => { server.stored = applyChange(server.stored, change); };
  return { server, page, text, shown, elsewhere };
}

it("sends quick changes one at a time and stores every one of them", async () => {
  const { server, page, text } = home();
  let open = () => {};
  server.gate = new Promise((done) => { open = done; });
  page.type({ kind: "text", stage: PLAN, value: "One" }, "Plan text");
  page.type({ kind: "text", stage: PLAN, value: "Two" }, "One");
  page.type({ kind: "questions", stage: PLAN, value: ["Why?"] }, []);
  page.own(BUILD, "user");
  page.move(BUILD, PLAN);
  const { stage: added, field } = page.newStage();
  page.add({ ...added, label: "Check" }, { ...field, label: "Check" }, "done");
  page.type({ kind: "text", stage: added.id, value: "New text" }, "");
  open();
  server.gate = null;
  await settle();
  expect(server.most).toBe(1);
  expect(server.stored.stages.map((item) => item.label)).toEqual(["Brief", "Build", "Plan", "Check", "Done"]);
  expect(server.stored.fields.map((item) => item.label)).toEqual(["Brief", "Build", "Plan", "Check"]);
  expect([text(PLAN), text(added.id)]).toEqual(["Two", "New text"]);
  expect(server.stored.stages[1]!.ownership_mode).toBe("user");
  expect(page.idle).toBe(true);
});

it("puts an edit on a newer record, and never writes over the same text", async () => {
  const { server, page, text, shown, elsewhere } = home();
  elsewhere({ kind: "text", stage: PLAN, value: "Theirs" });
  page.type({ kind: "text", stage: BUILD, value: "Mine" }, "Build text");
  // It waits in the line when the first refusal brings the newer record.
  page.type({ kind: "text", stage: PLAN, value: "My plan" }, "Plan text");
  await settle();
  expect([text(BUILD), text(PLAN)]).toEqual(["Mine", "Theirs"]);
  expect(shown(PLAN)).toBe("My plan");
  expect(page.editOf("text", PLAN)?.state).toBe("changed");

  // A look at the saved text keeps mine, and more typing does not save by itself.
  page.showSaved(page.editOf("text", PLAN)!);
  expect(shown(PLAN)).toBe("Theirs");
  page.saveMine(page.editOf("text", PLAN)!);
  await settle();
  expect(text(PLAN)).toBe("My plan");

  // Somebody saved while the person was typing, and the page read it before the person left.
  elsewhere({ kind: "text", stage: PLAN, value: "Theirs again" });
  page.receive(server.stored);
  page.type({ kind: "text", stage: PLAN, value: "Typed over old" }, "My plan");
  await settle();
  expect(text(PLAN)).toBe("Theirs again");
  expect(shown(PLAN)).toBe("Typed over old");
});

it("keeps text through failures, and knows a save whose answer was lost", async () => {
  const { server, page, text, shown } = home();
  server.next = ["fail"];
  page.type({ kind: "text", stage: PLAN, value: "Kept" }, "Plan text");
  await settle();
  expect(page.editOf("text", PLAN)?.state).toBe("failed");
  expect(shown(PLAN)).toBe("Kept");
  // The next save that works takes it along.
  page.type({ kind: "text", stage: BUILD, value: "Later" }, "Build text");
  await settle();
  expect([text(PLAN), text(BUILD)]).toEqual(["Kept", "Later"]);

  server.next = ["lost"];
  page.type({ kind: "text", stage: PLAN, value: "Landed" }, "Kept");
  await settle();
  expect(page.idle).toBe(true);
  expect(shown(PLAN)).toBe("Landed");

  server.next = ["refuse"];
  page.own(PLAN, "user");
  await settle();
  expect(page.shown.stages[1]!.ownership_mode).toBe("worker");
  expect(page.notes.get(PLAN)?.kind).toBe("failed");
});

it("keeps typed text of a stage that somebody removed, and shows a choice that changed there", async () => {
  const { server, page, shown, elsewhere } = home();
  elsewhere({ kind: "remove", stage: PLAN });
  elsewhere({ kind: "owner", stage: BUILD, value: "command" });
  page.type({ kind: "text", stage: PLAN, value: "Copy me" }, "Plan text");
  page.own(BUILD, "user");
  await settle();
  expect(page.editOf("text", PLAN)?.state).toBe("gone");
  expect(shown(PLAN)).toBe("Copy me");
  expect(page.notes.get(BUILD)?.kind).toBe("changed");
  expect(server.stored.stages.map((item) => item.id)).toEqual(["needs_brief", BUILD, "done"]);
  page.remove(PLAN);
  expect(page.idle).toBe(true);
  expect(shown(PLAN)).toBeUndefined();
});

it("brings a removed stage back with text that was still on its way or did not save", async () => {
  const { server, page, text } = home();
  server.next = ["fail"];
  page.type({ kind: "text", stage: PLAN, value: "Unsaved" }, "Plan text");
  await settle();
  page.remove(PLAN);
  await settle();
  expect(text(PLAN)).toBeUndefined();
  page.undoRemove();
  await settle();
  expect(text(PLAN)).toBe("Unsaved");
  expect(server.stored.stages.map((item) => item.id)).toEqual(["needs_brief", PLAN, BUILD, "done"]);

  let open = () => {};
  server.gate = new Promise((done) => { open = done; });
  server.next = ["refuse"];
  page.type({ kind: "text", stage: PLAN, value: "On its way" }, "Unsaved");
  page.remove(PLAN);
  page.undoRemove();
  open();
  server.gate = null;
  await settle();
  expect(page.shown.stages.find((item) => item.id === PLAN)?.instructions).toBe("On its way");

  // A refused remove gives the stage back, and a stranger's edit in it stays.
  server.stored = applyChange(server.stored, { kind: "text", stage: BUILD, value: "Theirs" });
  page.remove(BUILD);
  await settle();
  expect(text(BUILD)).toBe("Theirs");
  expect(page.notes.get(BUILD)?.kind).toBe("changed");
  expect(page.removed).toBeNull();
});

it("keeps a newer draft, and knows its own save when the answer was lost", async () => {
  const { server, page, text, shown, elsewhere } = home();
  server.next = ["lost"];
  page.type({ kind: "text", stage: PLAN, value: "One" }, "Plan text");
  page.type({ kind: "text", stage: PLAN, value: "Two" }, "One");
  await settle();
  expect([text(PLAN), page.idle]).toEqual(["Two", true]);

  server.next = ["lost"];
  page.own(BUILD, "user");
  page.own(BUILD, "worker");
  await settle();
  expect(server.stored.stages[2]!.ownership_mode).toBe("worker");

  elsewhere({ kind: "text", stage: PLAN, value: "Theirs" });
  page.type({ kind: "text", stage: PLAN, value: "Three" }, "Two");
  page.type({ kind: "text", stage: PLAN, value: "Four" }, "Three");
  await settle();
  page.saveMine(page.editOf("text", PLAN)!);
  await settle();
  expect([text(PLAN), shown(PLAN), page.idle]).toEqual(["Four", "Four", true]);

  // The person looks at the saved text and types on it, and it changes there once more.
  elsewhere({ kind: "text", stage: PLAN, value: "Theirs" });
  page.type({ kind: "text", stage: PLAN, value: "Five" }, "Four");
  await settle();
  page.showSaved(page.editOf("text", PLAN)!);
  elsewhere({ kind: "text", stage: PLAN, value: "Theirs 2" });
  page.receive(server.stored);
  page.type({ kind: "text", stage: PLAN, value: "Theirs and mine" }, "Theirs");
  await settle();
  expect([text(PLAN), shown(PLAN)]).toEqual(["Theirs 2", "Theirs and mine"]);
});

it("sends an edit back to the old text when an earlier save can still land", async () => {
  const { server, page, text } = home();
  server.next = ["fail"];
  page.type({ kind: "text", stage: PLAN, value: "Late" }, "Plan text");
  await settle();
  const sends = server.sends;
  page.type({ kind: "text", stage: PLAN, value: "Plan text" }, "Late");
  await settle();
  expect(server.sends).toBe(sends + 1);
  expect([text(PLAN), page.idle]).toEqual(["Plan text", true]);
});

it("keeps text through a remove that fails late, and through Undo of one whose answer was lost", async () => {
  const { server, page, text, shown } = home();
  server.next = ["fail"];
  page.type({ kind: "text", stage: PLAN, value: "Unsaved" }, "Plan text");
  await settle();
  server.next = ["refuse"];
  page.remove(PLAN);
  page.forgetRemoved(page.removed!);
  await settle();
  expect(shown(PLAN)).toBe("Unsaved");
  page.retry(page.editOf("text", PLAN)!);
  await settle();
  expect(text(PLAN)).toBe("Unsaved");

  let open = () => {};
  server.gate = new Promise((done) => { open = done; });
  server.next = ["lost"];
  page.remove(BUILD);
  page.undoRemove();
  page.type({ kind: "text", stage: BUILD, value: "After undo" }, "Build text");
  open();
  server.gate = null;
  await settle();
  expect([text(BUILD), page.idle]).toEqual(["After undo", true]);
});
