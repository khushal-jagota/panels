import type { StageReviewerSetting } from "../../../../server/shared/agentReviewer";
import type { AfterFail } from "../../../../server/shared/workflow";
import type { StageOwnershipMode, WorkerTypeRecord, WorkerTypeRecordStage } from "../types";
import { applyPatch, same, typedPath, valuesAt, type ProposalPatch, type StageProposal } from "./proposalEdits";

export { same };

/* The edits of a Worker type's workflow. Each one changes one part of the stored record, so it
   can go on top of a newer record when that part did not change there. */

export const EVERY_STAGE = "all";
export type StageField = WorkerTypeRecord["fields"][number];

export type WorkflowChange =
  | { kind: "text"; stage: string; value: string }
  /** The paragraph that the memory writes and the User can change. */
  | { kind: "learned"; stage: string; value: string }
  | { kind: "questions"; stage: string; value: string[] }
  | { kind: "name"; stage: string; value: string }
  | { kind: "proposal"; stage: string; patch: ProposalPatch }
  | { kind: "owner"; stage: string; value: StageOwnershipMode }
  /** `undefined` leaves the Reviewer to who makes the Ticket. */
  | { kind: "reviewer"; stage: string; value: StageReviewerSetting | undefined }
  /** `undefined` tells the Manager. */
  | { kind: "after_fail"; stage: string; value: AfterFail | undefined }
  /** `before` names the stage that it goes in front of. */
  | { kind: "move"; stage: string; before: string }
  | { kind: "add"; stage: string; added: WorkerTypeRecordStage; field: StageField; before: string }
  | { kind: "remove"; stage: string };

export const stageOf = (record: WorkerTypeRecord, id: string): WorkerTypeRecordStage | undefined =>
  record.stages.find((stage) => stage.id === id);

export const proposalOf = ({ structure, design }: Pick<WorkerTypeRecordStage, "structure" | "design">): StageProposal =>
  ({ ...(structure && { structure }), ...(design && { design }) });

function withStages(record: WorkerTypeRecord, stages: WorkerTypeRecordStage[], fields = record.fields): WorkerTypeRecord {
  return {
    ...record,
    stages,
    // Each result stands in the order of its stage, and Brief comes first.
    fields: stages.flatMap((stage) => fields.filter((field) => field.id === stage.gating_field))
  };
}

function putBefore(stages: WorkerTypeRecordStage[], stage: WorkerTypeRecordStage, before: string): WorkerTypeRecordStage[] {
  const named = stages.findIndex((item) => item.id === before);
  const at = named < 0 ? stages.findIndex((item) => item.is_terminal) : named;
  return at < 0 ? [...stages, stage] : [...stages.slice(0, at), stage, ...stages.slice(at)];
}

/** The record with the change on it. It returns the same record when there is nothing to change. */
export function applyChange(record: WorkerTypeRecord, change: WorkflowChange): WorkerTypeRecord {
  if (change.kind === "add") {
    if (stageOf(record, change.stage)) return record;
    return withStages(record, putBefore(record.stages, change.added, change.before), [...record.fields, change.field]);
  }
  if (change.kind === "text" && change.stage === EVERY_STAGE)
    return (record.guidance ?? "") === change.value ? record : { ...record, guidance: change.value };
  const stage = stageOf(record, change.stage);
  if (!stage) return record;
  const put = (next: WorkerTypeRecordStage, fields = record.fields) =>
    withStages(record, record.stages.map((item) => (item === stage ? next : item)), fields);
  switch (change.kind) {
    case "text":
      return (stage.instructions ?? "") === change.value ? record : put({ ...stage, instructions: change.value });
    case "learned": {
      if ((stage.learned ?? "") === change.value) return record;
      const { learned: _learned, ...rest } = stage;
      return put({ ...rest, ...(change.value && { learned: change.value }) });
    }
    case "questions":
      return same(stage.review_questions ?? [], change.value) ? record : put({ ...stage, review_questions: change.value });
    case "proposal": {
      const was = proposalOf(stage), next = applyPatch(was, change.patch);
      if (next === was) return record;
      const { structure: _structure, design: _design, ...rest } = stage;
      return put({ ...rest, ...next });
    }
    case "owner":
      return stage.ownership_mode === change.value ? record : put({ ...stage, ownership_mode: change.value });
    case "reviewer": {
      if (stage.reviewer === change.value) return record;
      const { reviewer: _reviewer, ...rest } = stage;
      return put({ ...rest, ...(change.value && { reviewer: change.value }) });
    }
    case "after_fail": {
      if (same(stage.after_fail, change.value)) return record;
      const { after_fail: _after_fail, ...rest } = stage;
      return put({ ...rest, ...(change.value && { after_fail: change.value }) });
    }
    case "name": {
      const fields = record.fields.map((field) => (field.id === stage.gating_field ? { ...field, label: change.value } : field));
      return stage.label === change.value && same(fields, record.fields) ? record : put({ ...stage, label: change.value }, fields);
    }
    case "remove":
      return withStages(record, record.stages.filter((item) => item !== stage));
    case "move": {
      const next = putBefore(record.stages.filter((item) => item !== stage), stage, change.before);
      return same(next.map((item) => item.id), record.stages.map((item) => item.id)) ? record : withStages(record, next);
    }
  }
}

/** The part of the record that the change replaces, to see whether it changed somewhere else.
 *  `undefined` means that its stage is not there, or the part of its proposal. */
export function partOf(record: WorkerTypeRecord, change: WorkflowChange | { kind: Exclude<WorkflowChange["kind"], "proposal">; stage: string }): unknown {
  if (change.kind === "add") return null;
  if (change.stage === EVERY_STAGE) return record.guidance ?? "";
  const stage = stageOf(record, change.stage);
  if (!stage) return undefined;
  switch (change.kind) {
    case "text": return stage.instructions ?? "";
    case "learned": return stage.learned ?? "";
    case "questions": return stage.review_questions ?? [];
    case "owner": return stage.ownership_mode;
    case "reviewer": return stage.reviewer ?? null;
    case "after_fail": return stage.after_fail ?? null;
    case "proposal": return valuesAt(proposalOf(stage), change.patch);
    case "name": return stage.label;
    case "move": return record.stages.map((item) => item.id);
    case "remove": return stage;
  }
}

/** Whether a person typed it. Typed text stays on the page when it does not save. */
export const isTyped = (change: WorkflowChange): boolean =>
  change.kind === "text" || change.kind === "learned" || change.kind === "questions" || change.kind === "name" || (change.kind === "proposal" && typedPath(change.patch) !== null);
