import { render } from 'svelte/server';
import { createRawSnippet } from 'svelte';
import { describe, expect, it } from 'vitest';
import TicketStageSection from '../src/components/TicketStageSection.svelte';
import PaneWithQueryClient from './fixtures/PaneWithQueryClient.svelte';
import type { TicketDetail } from '../src/lib/types';
import { finalApprovalFor, type WorkerTypeManifest } from '../src/lib/lifecycle';
import type { TicketValue } from '../src/lib/navigation/contracts';
import type { TicketState, ValidWorkspaceTicket } from '../src/lib/ticketWorkspace/contracts';
import { rowAheadOfRead, settledFieldEdit, ticketSection, ticketSectionFacts, ticketSectionFieldState } from '../src/lib/ticketSection';

const state:TicketState={group:'status_awaiting_approval',awaiting_approval:false,awaiting_agent_approval:true,assigned:false,
  agent_state:'idle',awaiting_reply:false,awaiting_answer:false,worker_setup:null};
const configuration:WorkerTypeManifest={worker_type:'coding',label:'Coding',stages:[
  {id:'needs_plan',label:'Plan',gating_field:'plan',ownership_mode:'worker',is_terminal:false},
  {id:'done',label:'Done',gating_field:null,ownership_mode:null,is_terminal:true}],
  fields:[{id:'plan',label:'Plan'}],advance:{needs_plan:'done'},ceiling_range:['needs_plan','done'],default_ceiling:'needs_plan',
  worker_profile_id:'coding',default_backend:'codex',default_model:null,default_reasoning_effort:null};
const detail:TicketDetail={id:'ticket',title:'Ticket',worker_type:'coding',stage:'needs_plan',ceiling:'needs_plan',
  ceiling_holder:{kind:'chief',id:'chief'},ticket_status:'awaiting_approval',is_backlogged:false,blocked:false,manager_id:null,
  conversation_id:'conversation',conversation_history:[],employee_backend:'codex',employee_launch_model:null,
  employee_launch_reasoning_effort:null,employee_configuration_editable:false,manager_title:null,
  field_values:{},pending_proposal:{field:'plan',body:'Exact body',proposed_by:'agent',created_at:1,proposal_id:2}};

describe('Ticket section presentation',()=>{
  it('shows final approval and completion without a Consequences stage',()=>{
    const pending=ticketSection(detail,configuration)!;
    expect(finalApprovalFor(pending.lifecycle, pending.record.value.stage)).toBe(true);
    expect(pending.lifecycle.advance.needs_plan).toBe('done');
    const completed=ticketSection({...detail,stage:'done',ceiling:'done',ticket_status:'empty',pending_proposal:null,field_values:{plan:'Exact body'}},configuration)!;
    expect(completed.record.value).toMatchObject({stage:'done',terminal:true,gating_field:null,proposal_field:null});
    expect(ticketSectionFieldState(completed,{group:'done'},'plan')).toBe('completed');
  });
  it('uses the loaded detail without a matching navigation or configuration tuple',()=>{
    const changed={...detail,stage:'done',pending_proposal:null};
    expect(ticketSection(changed,configuration)).toMatchObject({detail:changed,record:{value:{stage:'done',terminal:true,gating_field:null}}});
    const olderProposal={...detail,pending_proposal:{...detail.pending_proposal!,proposal_id:1}};
    expect(ticketSection(olderProposal,configuration)?.detail).toBe(olderProposal);
    const changedConfiguration={...configuration,stages:configuration.stages.map(stage=>({...stage,gating_field:null}))};
    expect(ticketSection(detail,changedConfiguration)?.record.value.gating_field).toBeNull();
  });
  // Risk: the page keeps an old state or decides on an old proposal after the sidebar moved on.
  it('reads again only when the sidebar row has facts that the read does not have',()=>{
    const read={...detail,...state,recap:'Recap',updated_at:2} as unknown as ValidWorkspaceTicket;
    const row={title:'Ticket',recap:'Recap',stage:'needs_plan',ticket_status:'awaiting_approval',ceiling:'needs_plan',ceiling_holder:{kind:'chief',id:'chief'},proposal_field:'plan',proposal_id:2,conversation_id:'conversation',updated_at:2,
      ...state} as unknown as TicketValue & TicketState;
    expect(rowAheadOfRead(row,read)).toBeNull();
    // The number of the last proposal stays on a row that has none.
    expect(rowAheadOfRead({...row,proposal_field:null},{...read,pending_proposal:null})).toBeNull();
    for(const newer of [{title:'Renamed'},{recap:'New recap'},{agent_state:'working' as const},{proposal_id:3},{conversation_id:null},{awaiting_reply:true}])
      expect(rowAheadOfRead({...row,...newer},read)).not.toBeNull();
  });
  it('shows the state of the read with the live marks of the conversation',()=>{
    const section=ticketSection(detail,configuration)!;
    expect(ticketSectionFieldState(section,state,'plan')).toBe('current-awaiting-approval');
    expect(ticketSectionFacts(section,state,{message_for_owner:true})).toMatchObject({group:'status_awaiting_approval',
      ticket_status:'awaiting_approval',conversation_signal:{message_for_owner:true}});
    // A live mark and an older proposal cannot overrule the server's status or group.
    const blocked=ticketSection({...detail,ticket_status:'blocked'},configuration)!;
    expect(ticketSectionFacts(blocked,{...state,group:'blocked'},{working:true})).toMatchObject({
      ticket_status:'blocked',group:'blocked',conversation_signal:{working:true}
    });
    expect(ticketSectionFacts(section,state,{}).conversation_signal).toEqual({});
  });
  it('shows a running command on the current stage and in the dock, while the Worker is idle',()=>{
    const command={...configuration,stages:configuration.stages.map(stage=>stage.id==='needs_plan' ? {...stage,ownership_mode:'command' as const} : stage)};
    const section=ticketSection({...detail,ticket_status:'agent_owned',pending_proposal:null},command)!;
    const facts=ticketSectionFacts(section,{...state,group:'agent',awaiting_agent_approval:false,agent_state:'running_command'},{working:false});
    const empty=createRawSnippet(()=>({render:()=>'<i></i>'}));
    const stage=render(TicketStageSection,{props:{name:'plan',ticketStage:'needs_plan',lifecycle:section.lifecycle,
      reviewer:empty,work:empty,live:{...facts,id:'ticket',title:'Ticket',stage:'needs_plan',conversation_id:'conversation'}}}).body;
    expect(stage).toContain('data-conversation-signal="running_command"');
    const dock=render(PaneWithQueryClient,{props:{conversationId:'conversation',draftKey:'command',onSend:async()=>'accepted' as const,
      conversationState:'rest',runningCommand:facts.agent_state==='running_command'}}).body;
    expect(dock).toContain('data-conversation-rest-state="running-command"');
    expect(dock).toContain('Running command');
  });
  it('marks the stage of a blocked Ticket with a parked proposal as waiting',()=>{
    const section=ticketSection({...detail,ticket_status:'blocked',blocked:true,ceiling_holder:{kind:'owner',id:'owner'}},configuration)!;
    expect(ticketSectionFieldState(section,{group:'blocked'},'plan')).toBe('current-waiting');
  });
  it('sends a settled-field edit with the exact text it replaces',()=>{
    expect(settledFieldEdit('plan','New plan','Exact body\n')).toEqual({
      field_values:{plan:'New plan'},replaced_field_values:{plan:'Exact body\n'}});
    expect(settledFieldEdit('plan','First text','')).toEqual({field_values:{plan:'First text'},replaced_field_values:{plan:''}});
  });
});
