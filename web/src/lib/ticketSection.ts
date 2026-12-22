import type { TicketValue } from './navigation/contracts';
import type { ConversationSignal } from './conversationSignal';
import type { TicketState, ValidWorkspaceTicket } from './ticketWorkspace/contracts';
import type { TicketDetail } from './types';
import type { WorkflowManifest } from './lifecycle';
import { buildLifecycle, ticketStageVisualStateFor, type Lifecycle } from './lifecycle';
import { stageMarkerStatus } from '../../../server/tickets/logic/status_presentation';
import type { FieldStageVisualState } from './ui';

export type TicketSection = {
  readonly record: {readonly id:string; readonly value:Pick<TicketValue,
    'stage'|'gating_field'|'stage_ownership'|'terminal'|'ticket_status'|'ceiling'|'ceiling_holder'|
    'is_backlogged'|'blocked'|'conversation_id'|'proposal_field'|'proposal_created_at'|'proposal_id'|'worker_setup'>};
  readonly detail: TicketDetail;
  readonly lifecycle: Lifecycle;
};

/** Render the loaded Ticket directly. The server decides whether an action is valid. */
export function ticketSection(detail:TicketDetail | undefined,configuration:WorkflowManifest | undefined):TicketSection | undefined {
  if(!detail || !configuration) return undefined;
  const lifecycle=buildLifecycle(configuration),stage=configuration.stages.find(stage=>stage.id===detail.stage);
  return {detail,lifecycle,record:{id:detail.id,value:{
    stage:detail.stage,gating_field:stage?.gating_field ?? null,stage_ownership:stage?.ownership_mode ?? null,
    terminal:stage?.is_terminal ?? false,ticket_status:detail.ticket_status ?? 'empty',
    ceiling:detail.ceiling,ceiling_holder:detail.ceiling_holder,is_backlogged:detail.is_backlogged ?? false,
    blocked:detail.blocked ?? false,conversation_id:detail.conversation_id,
    proposal_field:detail.pending_proposal?.field ?? null,proposal_created_at:detail.pending_proposal?.created_at ?? null,
    proposal_id:detail.pending_proposal?.proposal_id ?? 0,worker_setup:detail.worker_setup ?? null,
  }}};
}

/** The PATCH body for an edit of a settled field. It names the text the edit replaces, the
 *  settled text the editor showed when editing began, and the server refuses the edit when the
 *  field changed since. */
export function settledFieldEdit(field:string,body:string,replaced:string):{field_values:Record<string,string>;replaced_field_values:Record<string,string>} {
  return {field_values:{[field]:body},replaced_field_values:{[field]:replaced}};
}
/** The same for a result with parts. The server checks the text as it checks a proposal. */
export function settledPartsEdit(field:string,text:string,replaced:string):{filed_texts:Record<string,string>;replaced_filed_texts:Record<string,string>} {
  return {filed_texts:{[field]:text},replaced_filed_texts:{[field]:replaced}};
}

type SharedFacts = Pick<ValidWorkspaceTicket,'title' | 'recap' | 'stage' | 'ticket_status' | 'ceiling' | 'conversation_id' | 'updated_at' | keyof TicketState> & {ceiling_holder:{kind:string;id:string}};
function sharedFacts(value:SharedFacts,proposal_id:number):string {
  return JSON.stringify([value.title,value.recap,value.stage,value.ticket_status,value.ceiling,value.ceiling_holder.kind,value.ceiling_holder.id,proposal_id,value.conversation_id,value.updated_at,value.group,value.awaiting_approval,
    value.awaiting_agent_approval,value.assigned,value.agent_state,value.awaiting_answer,value.awaiting_reply,value.worker_setup ?? null]);
}

/** Changes when the sidebar row has facts that the page's read does not have yet. Null when they agree. */
export function rowAheadOfRead(row:TicketValue & TicketState,read:ValidWorkspaceTicket):string | null {
  const ahead=sharedFacts(row,row.proposal_field===null ? 0 : row.proposal_id);
  return ahead===sharedFacts(read,read.pending_proposal?.proposal_id ?? 0) ? null : ahead;
}

/** The state the server decided, with the live marks of the conversation. */
export function ticketSectionFacts(section:TicketSection,state:TicketState,signal:Partial<ConversationSignal>) {
  return {
    group:state.group,awaiting_approval:state.awaiting_approval,awaiting_agent_approval:state.awaiting_agent_approval,
    assigned:state.assigned,agent_state:state.agent_state,awaiting_reply:state.awaiting_reply,awaiting_answer:state.awaiting_answer,
    ticket_status:section.record.value.ticket_status,
    conversation_signal:state.agent_state==='running_command' ? {...signal,running_command:true} : signal,
  };
}

/** The stage marker shows the same group as the heading. */
export function ticketSectionFieldState(section:TicketSection,{group}:Pick<TicketState,'group'>,field:string):FieldStageVisualState {
  const row=section.record.value;
  return ticketStageVisualStateFor(section.lifecycle,{ticketStage:row.stage,ticketStatus:stageMarkerStatus(group,row.ticket_status),fieldName:field,
    fieldHasProposal:row.proposal_field===field && group!=='blocked'});
}
