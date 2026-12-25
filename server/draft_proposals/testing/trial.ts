/** The part of a test home that holds invented emails, and counts what would have gone out. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHIEF, OWNER } from '../../core/contracts.ts';
import type { Area, AreaServices } from '../../core/authority/register.ts';
import type { ConnectorSettings } from '../../connections/connector/process.ts';
import { insert_draft, write_draft } from '../../connections/drafts/data.ts';
import type { Draft } from '../../connections/drafts/data.ts';
import { connection_paths } from '../../connections/vault.ts';
import { apply } from '../../tickets/core/apply.ts';
import { link_ticket_conversation } from '../../tickets/testing/conversation_link.ts';
import { workflow_from_preset } from '../../worker_types/store.ts';
import { configured_worker_type_registry } from '../../worker_types/configuration.ts';
import { add_stand_in_account, StandInGmail } from './stand_in_gmail.ts';
import { TRIAL_EMAILS } from './trial_emails.ts';
import type { TrialEmail } from './trial_emails.ts';

const ACCOUNTS = {
  main: { name: 'alex@northlight.example', login: 'login-main' },
  billing: { name: 'billing@northlight.example', login: 'login-billing', off: ['send_email'] },
  signed_out: { name: 'studio@northlight.example', login: null },
};
const conversation_of = (ticket_id: string) => `trial-${ticket_id}`;
const escaped = (text: string) => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

export class EmailTrial {
  private gmail: StandInGmail | null = null;
  readonly connector = (settings: () => ConnectorSettings): StandInGmail =>
    (this.gmail = new StandInGmail(settings, {
      logins: new Map(
        Object.values(ACCOUNTS).flatMap(({ login, name }) => (login ? [[login, name]] : [])),
      ),
      delay: 900,
    }));

  readonly area: Area = {
    prefix: '/api/test/emails',
    routes: async (app, services) => {
      app.post('/seed', async () => {
        const ticket_ids = this.seed(services);
        // Send back needs a conversation that can get the note.
        for (const ticket_id of ticket_ids) {
          const started = await app.inject({
            ...{ method: 'POST', url: '/api/conversation/conversations' },
            payload: {
              ...{ conversation_id: conversation_of(ticket_id) },
              ...{ backend_key: 'codex', model: 'sample-primary' },
            },
          });
          if (started.statusCode !== 201) throw new Error(started.body);
          services.database.write((tx) =>
            link_ticket_conversation(
              tx,
              ticket_id,
              conversation_of(ticket_id),
              services.clock.nowUnix(),
            ),
          );
        }
        return { ticket_ids };
      });
      app.get('/count', async () => ({ emails: this.gmail!.outbox }));
      app.get('/', async (_request, reply) => reply.type('text/html').send(this.page()));
    },
  };
  /** What the User looks at beside the app. */
  private page(): string {
    const { outbox } = this.gmail!;
    const rows = outbox.map(
      ({ input }) =>
        `<li>${escaped(String(input.subject))}<br><small>to ${escaped(String(input.to))}</small></li>`,
    );
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="2"><title>${outbox.length} sent</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;margin:48px auto;max-width:560px;padding:0 20px}h1{font-size:72px;line-height:1;margin:0}li{margin-top:12px}small{opacity:.7}</style><p>Emails that the stand-in Gmail sent</p><h1 data-count>${outbox.length}</h1><p>No real email left this computer.</p><ol>${rows.join('')}</ol>`;
  }

  private seed(services: AreaServices): string[] {
    const now = services.clock.nowUnix();
    const { directory } = connection_paths(services.config.db_path);
    services.database.write((tx) => {
      for (const [account_id, account] of Object.entries(ACCOUNTS))
        add_stand_in_account(tx, { account_id, ...account, now });
    });
    return TRIAL_EMAILS.map((email, index) => this.add(services, directory, email, now + index));
  }
  private add(
    { database }: AreaServices,
    directory: string,
    email: TrialEmail,
    now: number,
  ): string {
    const gmail = this.gmail!;
    const { account = 'main', reply_to } = email;
    const to = String(email.input.to);
    if (email.on_send === 'refuse') gmail.refuses_mail_to.add(to);
    if (email.on_send === 'go_silent') gmail.goes_silent.add(to);
    const threadId = randomUUID();
    if (reply_to)
      gmail.threads.set(threadId, [
        { ...reply_to, internalDate: String((now - 17 * 3600) * 1000) },
      ]);
    mkdirSync(join(directory, 'drafts'), { recursive: true });
    const files = (email.files ?? []).map(([name, byte_count]) => {
      const copy = randomUUID();
      writeFileSync(join(directory, 'drafts', copy), Buffer.alloc(byte_count, 'invented '));
      return { file_id: randomUUID().replaceAll('-', ''), copy, name, byte_count };
    });
    const draft: Draft = {
      ...{ kind: 'draft', card_id: randomUUID(), service: 'gmail', service_name: 'Gmail' },
      ...{ account_id: account, account_name: ACCOUNTS[account].name, files },
      ...{
        provider_account_id: ACCOUNTS[account].name,
        connector_id: ACCOUNTS[account].login,
        note: null,
      },
      tool: {
        ...{ tool: reply_to ? 'reply_to_thread' : 'send_email' },
        ...{ description: null, effect: 'change' },
      },
      input: {
        ...email.input,
        ...(reply_to ? { threadId } : {}),
        ...(files.length
          ? { attachments: files.map(({ file_id, name }) => ({ file: { fileId: file_id, name } })) }
          : {}),
      },
      ...{ state: 'waits', reason: null, sent_at: null, replaced_by: null },
    };
    return database.write((tx) => {
      const preset = workflow_from_preset(configured_worker_type_registry().require('coding'));
      const [brief, first, last] = [preset.stages[0]!, preset.stages[1]!, preset.stages.at(-1)!];
      const structure = [{ id: 'email', kind: 'draft', label: 'Email', guidance: 'One email.' }];
      const ticket = apply(tx, 'create', {
        title: email.title,
        ...{
          worker_type: null,
          employee_backend: 'codex',
          employee_launch_model: 'sample-primary',
        },
        workflow: {
          ...preset,
          specialist_skill: null,
          fields: preset.fields
            .filter(({ id }) => [brief.gating_field, first.gating_field].includes(id))
            .map((field) =>
              field.id === first.gating_field ? { ...field, label: 'Email' } : field,
            ),
          stages: [brief, { ...first, label: 'Email', structure }, last],
        },
        ...{ brief: email.recap, principal: OWNER, now, title_max_chars: 200 },
        ...{ stage_reviewers: { [brief.id]: null, [first.id]: OWNER } },
      });
      const requester = { requester_kind: 'ticket', requester_id: ticket.id } as const;
      insert_draft(tx, draft, {
        conversation_id: conversation_of(ticket.id),
        ...requester,
        created_at: now,
      });
      const principal = { kind: 'ticket', id: ticket.id } as const;
      apply(tx, 'propose', ticket.id, { body: draft.card_id, principal, now });
      apply(tx, 'edit', ticket.id, {
        edit: { recap: email.recap },
        ...{ title_max_chars: 200, principal: CHIEF, now },
      });
      if (email.ended) write_draft(tx, { ...draft, state: 'ended' });
      return ticket.id;
    });
  }
}
