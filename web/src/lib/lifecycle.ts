import { approvalEndsTicket, currentStageMark } from "../../../server/tickets/logic/status_presentation";
// ui.ts must not import from this file, because this file imports from ui.ts and that would make
// a cycle.
import {
  labelize,
  stageLabel,
  type FieldStageVisualState,
  type TicketStageVisualInput
} from "./ui";
import type { StageOwnershipMode, TicketDetail } from "./types";

import { after_fail_words, MAX_REPAIRS } from "../../../server/shared/workflow";
import type { WorkflowControlsManifest, WorkerTypeManifest as WorkerManifest } from "../../../server/shared/workflow";
export type { ManifestStage, FieldDefinition as ManifestField } from "../../../server/shared/workflow";
export type WorkflowManifest = WorkflowControlsManifest & { guidance?: string };
export type WorkerTypeManifest = WorkflowManifest &
  Pick<WorkerManifest, "worker_type" | "default_backend" | "default_reasoning_effort"> & {
    creatable?: boolean;
    default_model: string | null;
  };

export type WorkerTypesResponse = {
  worker_types: WorkerTypeManifest[];
};

export type Lifecycle = {
  workerType: string | null;
  workerTypeLabel: string;
  fieldIds: string[];
  stageOrder: string[];
  gatingField: Record<string, string>;
  gatedStage: Record<string, string>;
  advance: Record<string, string>;
  ceilingRange: string[];
  fieldLabel: Record<string, string>;
  stageLabel: Record<string, string>;
  stageOwnershipMode: Record<string, StageOwnershipMode | null>;
  stageIsTerminal: Record<string, boolean>;
};

export function buildLifecycle(m: WorkflowManifest | WorkerTypeManifest): Lifecycle {
  const gatingField: Record<string, string> = {};
  const gatedStage: Record<string, string> = {};
  const stageLabel: Record<string, string> = {};
  const stageOwnershipMode: Record<string, StageOwnershipMode | null> = {};
  const stageIsTerminal: Record<string, boolean> = {};
  for (const stage of m.stages) {
    stageLabel[stage.id] = stage.label;
    stageOwnershipMode[stage.id] = stage.ownership_mode;
    stageIsTerminal[stage.id] = stage.is_terminal;
    if (!stage.is_terminal && stage.gating_field) {
      gatingField[stage.id] = stage.gating_field;
      gatedStage[stage.gating_field] = stage.id;
    }
  }
  const fieldLabel: Record<string, string> = {};
  for (const field of m.fields) {
    fieldLabel[field.id] = field.label;
  }
  return {
    workerType: m.worker_type,
    workerTypeLabel: m.label,
    fieldIds: m.fields.map((f) => f.id),
    stageOrder: m.stages.map((s) => s.id),
    gatingField,
    gatedStage,
    advance: { ...m.advance },
    ceilingRange: [...m.ceiling_range],
    fieldLabel,
    stageLabel,
    stageOwnershipMode,
    stageIsTerminal
  };
}

export function gatingFieldFor(lc: Lifecycle | null, stage: string): string | null {
  if (!lc) return null;
  return lc.gatingField[stage] || null;
}

export function advanceTargetFor(
  lc: Lifecycle | null,
  stage: string,
  ceiling: string
): string | null {
  if (!lc) return null;
  return lc.advance[stage] || null;
}

export function fieldLabelFor(lc: Lifecycle | null, field: string): string {
  return lc?.fieldLabel[field] || labelize(field);
}

export function stageLabelFor(lc: Lifecycle | null, stage: string): string {
  return lc?.stageLabel[stage] || stageLabel(stage);
}

/** The name that a step has on the Ticket page. */
export function stageNameFor(lc: Lifecycle | null, stage: string): string {
  const field = gatingFieldFor(lc, stage);
  return field ? fieldLabelFor(lc, field) : stageLabelFor(lc, stage);
}

export function ceilingOptionsFor(
  lc: Lifecycle | null,
  floorStage: string
): Array<{ value: string; label: string }> {
  if (!lc) return [];
  let start = lc.stageOrder.indexOf(floorStage);
  if (start < 0) start = 0;
  return lc.stageOrder.slice(start).filter((stage) => lc.ceilingRange.includes(stage)).map((stage) => ({
    value: stage,
    label: stageLabelFor(lc, stage)
  }));
}

/** Both approval and limit edits start with the current Stage. Done takes no review, so it is not a choice. */
export function ceilingPickerChoices(
  lc: Lifecycle | null,
  currentStage: string | null
): Array<{ value: string; name: string }> {
  return ceilingOptionsFor(
    lc,
    currentStage || lc?.ceilingRange[0] || "needs_brief"
  ).filter((option) => option.value !== "done").map((option) => ({ value: option.value, name: option.label }));
}

export function finalApprovalFor(lc: Lifecycle | null, stage: string): boolean {
  if (!lc) return false;
  return approvalEndsTicket(lc.stageOrder.map((id) => ({ id, is_terminal: lc.stageIsTerminal[id] === true })), stage);
}

export function preferredScopeCeilingFor(
  lc: Lifecycle | null,
  newStage: string | null
): string | null {
  if (!lc) return null;
  const options = ceilingOptionsFor(lc, newStage || lc.ceilingRange[0] || "needs_brief");
  // Approval passes the stage after the pending proposal here, so advancing again skips the next
  // approval gate.
  if (newStage && options.some((option) => option.value === newStage)) return newStage;
  const terminal = [...options].reverse().find((option) =>
    !Object.prototype.hasOwnProperty.call(lc.advance, option.value)
  );
  return terminal?.value || options.at(-1)?.value || newStage || null;
}

export function fieldIsPassedFor(
  lc: Lifecycle | null,
  field: string,
  stage: string
): boolean {
  if (!lc) return false;
  return lc.stageOrder.indexOf(stage) > lc.stageOrder.indexOf(lc.gatedStage[field]);
}

export function ticketStageVisualStateFor(
  lc: Lifecycle | null,
  {
    ticketStage,
    ticketStatus,
    fieldName,
    fieldHasProposal = false
  }: TicketStageVisualInput
): FieldStageVisualState {
  if (!lc) return "upcoming";
  if (ticketStage === "done") return "completed";

  if (fieldIsPassedFor(lc, fieldName, ticketStage)) return "completed";

  if (gatingFieldFor(lc, ticketStage) === fieldName) {
    return currentStageMark(ticketStatus,fieldHasProposal);
  }

  return "upcoming";
}

/** The Ticket is at a stage whose step is a command, not a Worker's turn. */
export function isCommandStage(detail: Pick<TicketDetail, "stage" | "workflow"> | undefined): boolean {
  return detail?.workflow?.stages.find(stage => stage.id === detail.stage)?.ownership_mode === "command";
}

/**
 * A send back needs somewhere to go: the Worker's conversation, or, on a command stage, the
 * command's next run, which takes the note in its context.
 */
export function canSendBack(detail: Pick<TicketDetail, "conversation_id" | "stage" | "workflow">): boolean {
  return Boolean(detail.conversation_id) || isCommandStage(detail);
}

/** What a command stage does after a fail, or null when its next fail stops the Ticket. */
export function afterFailWords(detail: Pick<TicketDetail, "workflow" | "field_approvals">, stageId: string): string | null {
  const stages = detail.workflow?.stages ?? [];
  const stage = stages.find(({ id }) => id === stageId);
  if (!stage?.after_fail) return null;
  const first = stage.repeats ?? stage.id;
  const fails = stages.filter((round) => (round.repeats ?? round.id) === first && detail.field_approvals?.[round.gating_field ?? ""]?.method === "failed");
  return fails.length < MAX_REPAIRS ? after_fail_words(stage.after_fail) : null;
}
