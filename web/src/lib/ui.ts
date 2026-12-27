export type FieldStageVisualState =
  | "completed"
  | "current-running"
  | "current-waiting"
  | "current-assigned"
  | "current-awaiting-approval"
  | "errored"
  | "upcoming"
  | "reply-seen"
  | "needs-me";

export function stageLabel(value: string): string {
  return String(value).replace(/_/g, " ");
}

/** Agents read the saved name "New Worker type" in the `panels` command. */
export function workerTypeName(label: string): string {
  return label === "New Worker type" ? "New task type" : label;
}

export function labelize(value: string, options?: { capitalize?: boolean }): string {
  if (options?.capitalize === false) return String(value).replace(/_/g, " ");
  const text = String(value).replace(/_/g, " ").trim();
  if (!text) return "";
  return text[0].toUpperCase() + text.slice(1);
}

export type TicketStageVisualInput = {
  ticketStage: string;
  ticketStatus?: string | null;
  fieldName: string;
  fieldHasProposal?: boolean;
};

export function errorCode(error: unknown): string {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code || "error")
    : "error";
}

export function errorMessage(error: unknown): string {
  return error && typeof error === "object" && "message" in error
    ? String((error as { message?: unknown }).message || "request failed")
    : "request failed";
}
