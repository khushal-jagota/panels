import { TICKET_GROUPS, USER_REVIEW, MANAGER_REVIEW, USER_ANSWER, WORKER_STATUS_LABEL, type TicketGroup } from "../../../server/tickets/logic/status_presentation";
import type { WorkAttention } from "./types";

export type WorkItemAttentionFacts = Omit<WorkAttention, 'awaiting_reply' | 'awaiting_answer' | 'agent_state'> & {
  awaiting_reply: boolean | null;
  awaiting_answer: boolean | null;
  agent_state: import('./types').AgentState | null;
};

export type WorkItemTicketFacts = WorkItemAttentionFacts & {
  group: TicketGroup;
  integrity_error?: {reason:string};
  machine_id?: string;
  locale?: import("./ticketMachines").TicketLocale;
  conversation_signal?: Partial<import("./conversationSignal").ConversationSignal>;
  worker_setup?: import("./navigation/contracts").WorkerSetup | null;
  id: string;
  title: string;
  recap?: string;
  recap_updated_at?: number | null;
  recap_reference?:import("./navigation/contracts").ViewContentReference|null;
  recap_preview?: string;
  blocked?: boolean;
  stage: string;
  stage_label?: string;
  ceiling?: string;
  ceiling_label?: string;
  ceiling_holder?: import("./navigation/contracts").PrincipalValue;
  ceiling_holder_name?: string;
  stage_ownership?: string | null;
  terminal?: boolean;
  worker_type?: string | null;
  conversation_id?: string | null;
  ticket_status: string;
  is_backlogged?: boolean;
  gating_field?: string | null;
  activity_at?: number;
};

export type WorkItemTicketGroupKey = Exclude<TicketGroup, "awaiting_reply">;

export type WorkItemTicketGroupDefinition = {
  key: WorkItemTicketGroupKey;
  label: string;
  quiet: boolean;
  attention: boolean;
};

const groupDetails = {
  awaiting_approval: { label: USER_REVIEW, quiet: false, attention: true },
  awaiting_answer: { label: USER_ANSWER, quiet: false, attention: true },
  assigned: { label: "Paired", quiet: false, attention: true },
  errored: { label: "Errored", quiet: false, attention: true },
  backlog: { label: "Backlogged", quiet: false, attention: false },
  agent: { label: WORKER_STATUS_LABEL, quiet: false, attention: false },
  status_awaiting_approval: { label: MANAGER_REVIEW, quiet: true, attention: false },
  empty: { label: "Empty", quiet: true, attention: false },
  blocked: { label: "Blocked", quiet: true, attention: false },
  done: { label: "Done", quiet: true, attention: false }
};

export const WORK_ITEM_TICKET_GROUPS: readonly WorkItemTicketGroupDefinition[] = TICKET_GROUPS
  .filter((key) => key !== "awaiting_reply")
  .map((key) => ({ key, ...groupDetails[key] }));

export type WorkItemTicketGroup<T extends WorkItemTicketFacts> =
  WorkItemTicketGroupDefinition & { tickets: T[] };

export function workItemTicketOrder(
  left: WorkItemTicketFacts,
  right: WorkItemTicketFacts
): number {
  return (
    (right.activity_at ?? 0) - (left.activity_at ?? 0) ||
    left.title.localeCompare(right.title, undefined, { sensitivity: "base" }) ||
    left.id.localeCompare(right.id)
  );
}

export function workItemWorkGroups<T extends WorkItemTicketFacts>(
  tickets: readonly T[]
): WorkItemTicketGroup<T>[] {
  return WORK_ITEM_TICKET_GROUPS.flatMap((definition) => {
    const grouped = tickets.filter((ticket) => ticket.group === definition.key).sort(workItemTicketOrder);
    return grouped.length ? [{ ...definition, tickets: grouped }] : [];
  });
}
