import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import TicketStageSection from './fixtures/TicketStageSectionWithQueryClient.svelte';
import TicketFieldBody from './fixtures/TicketFieldBodyWithQueryClient.svelte';
import type { TicketFieldApproval } from '../src/lib/types';

function field(approval?: TicketFieldApproval): string {
  return render(TicketStageSection, { props: {
    name: 'plan', value: 'Agreed plan', ticketStage: 'done', stageState: 'completed',
    approval
  } }).body;
}

describe('Ticket field approval presentation', () => {
  it('keeps each approval visible in the collapsed field summary and keeps UI managers generic', () => {
    const approvals: TicketFieldApproval[] = [
      {method: 'explicit_accept', principal: {kind: 'owner', id: 'owner'}, display_label: 'Approved by Owner'},
      {method: 'explicit_accept', principal: {kind: 'chief', id: 'chief'}, display_label: 'Approved by Chief'},
      {method: 'explicit_accept', principal: {kind: 'manager', id: 'item-private-id'}, display_label: 'Approved by Project release'},
      {method: 'auto_accept', principal: null, display_label: 'Auto-accepted'},
      {method: 'unknown', principal: null, display_label: 'Approval unknown'},
    ];
    const labels = ['You approved', 'The Boss approved', 'Manager approved', 'Auto-accepted', 'Approval unknown'];
    const reviews = ["You approved", "The Boss approved", "Manager approved", "Not reviewed", "Reviewed"];
    approvals.forEach((approval, index) => {
      const html = field(approval);
      expect(html).toContain('aria-expanded="false"');
      expect(html.match(/<button[^>]*>[\s\S]*?<\/button>/)?.[0]).toContain(labels[index]);
      expect(html).toMatch(new RegExp(`class="reviewer-name[^>]*>(<!--.*?-->)*${reviews[index]}<`));
      expect(html).not.toContain('Agreed plan');
      expect(html).not.toContain('data-markdown-inline-edit');
      expect(html).not.toContain('Project release');
      expect(html).not.toContain('item-private-id');
    });
    // Risk: a stage that was sent back reads as approved. The Worker's mark for Done must not show on it.
    const back = field({method: 'sent_back', principal: {kind: 'chief', id: 'chief'}, display_label: 'Sent back by Chief'});
    expect(back).toContain('The Boss sent it back');
    expect(back).not.toContain('stage-mark--completed');
    expect(back).not.toContain('approved');
    // Risk: a command that failed before its repair reads as passed.
    const failed = field({method: 'failed', principal: null, display_label: 'Failed'});
    expect(failed).toContain('>Failed<');
    expect(failed).toContain('stage-mark--errored');
    expect(field()).not.toContain('page-meta');
    expect(field()).not.toContain('Approval unknown');
    // Risk: a finished result with parts opens as its stored text, with the marks of its parts.
    const save = async () => undefined;
    const parts = render(TicketFieldBody, { props: {
      field: { ticket_id: 't_1', field: 'plan', value: '', revision: '1', editable_text: '=== why\nOne day', card: {
        structure: [{ id: 'why', kind: 'text', label: 'Why', guidance: '' }, { id: 'cost', kind: 'number', label: 'Cost', guidance: '', optional: true }],
        design: null, values: { why: 'One day' }, edited_at: null } },
      editable: true, emptyText: '', approvalLabel: 'You approved', onSave: save, onSaveParts: save,
      partDraft: () => ({ value: null, error: null, saving: false })
    } }).body;
    expect(parts).not.toContain('>Edit<');
    expect(parts).toContain('data-markdown-inline-edit');
  });
});
