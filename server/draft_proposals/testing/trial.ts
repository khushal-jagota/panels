/** The part of a test home that holds invented emails, and counts what would have gone out. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWNER } from '../../core/contracts.ts';
import type { Area, AreaServices } from '../../core/authority/register.ts';
import type { ConnectorSettings } from '../../connections/connector/process.ts';
import type { ScriptedBackendRegistry } from '../../conversation/testing/scripted_registry.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import { insert_draft, write_draft } from '../../connections/drafts/data.ts';
import type { Draft } from '../../connections/drafts/data.ts';
import { read_draft } from '../../connections/drafts/index.ts';
import { connection_paths } from '../../connections/vault.ts';
import { apply } from '../../tickets/core/apply.ts';
import { link_ticket_conversation } from '../../tickets/testing/conversation_link.ts';
import { workflow_from_preset } from '../../worker_types/store.ts';
import { configured_worker_type_registry } from '../../worker_types/configuration.ts';
import { add_stand_in_account, StandInGmail } from './stand_in_gmail.ts';
import { TRIAL_EMAILS } from './trial_emails.ts';
import type { TrialEmail } from './trial_emails.ts';
import { EMAIL, TRIAL_JOBS } from './trial_jobs.ts';
import type { TrialJob, TrialMail, TrialStep } from './trial_jobs.ts';
import { stage_of_step, TrialPlayer } from './trial_player.ts';

const ACCOUNTS = {
  main: { name: 'alex@northlight.example', login: 'login-main' },
  billing: { name: 'billing@northlight.example', login: 'login-billing', off: ['send_email'] },
  signed_out: { name: 'studio@northlight.example', login: null },
};
/** One email that ends its Ticket. */
const job_of = (email: TrialEmail): TrialJob => ({
  ...{ title: email.title, brief: email.recap, account_changed: email.ended },
  ended: () => 'The email went out.',
  steps: [
    {
      ...{ id: 'needs_email', kind: 'review', label: 'Email', recap: email.recap },
      structure: [EMAIL],
      mail: ({ version }) => (version === 1 ? email : { ...email, on_send: undefined }),
    },
  ],
});
const conversation_of = (ticket_id: string) => `trial-${ticket_id}`;
const escaped = (text: string) => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

export class EmailTrial {
  private gmail: StandInGmail | null = null;
  private player: TrialPlayer | null = null;
  private directory = '';
  private readonly registry: ScriptedBackendRegistry;
  constructor(registry: ScriptedBackendRegistry) {
    this.registry = registry;
  }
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
      let stop: (() => Promise<void>) | null = null;
      app.addHook('onClose', async () => await stop?.());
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
        stop = this.player!.start(async () => {
          await app.inject({ method: 'POST', url: '/api/test/poll/mover' });
        });
        return { ticket_ids };
      });
      app.post<{ Params: { ticket_id: string; news: 'answer' | 'silence' } }>(
        '/jobs/:ticket_id/:news',
        async ({ params }) => {
          this.player!.hear(params.ticket_id, params.news);
          return { ok: true };
        },
      );
      app.get('/count', async () => ({
        emails: this.gmail!.outbox,
        jobs: this.player?.view() ?? [],
      }));
      app.get('/', async (_request, reply) => reply.type('text/html').send(this.page()));
    },
  };
  /** What the User looks at beside the app. */
  private page(): string {
    const { outbox } = this.gmail!;
    const mails = outbox.map(
      ({ input }) =>
        `<li>${escaped(String(input.subject))}<br><small>to ${escaped(String(input.to))}</small></li>`,
    );
    const press = (id: string, news: string, words: string) =>
      `<button onclick="fetch('/api/test/emails/jobs/${id}/${news}',{method:'POST'}).then(()=>location.reload())">${words}</button>`;
    const jobs = (this.player?.view() ?? []).map(
      ({ ticket_id: id, title, step, can_pass }) =>
        `<li><a href="/#/ticket/${id}">${escaped(title)}</a><br><small>${escaped(step)}</small>${
          can_pass
            ? `<p>${press(id, 'silence', '7 days pass, and nobody answers')} ${press(id, 'answer', 'An answer comes')}</p>`
            : ''
        }</li>`,
    );
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="2"><title>Test controls, ${outbox.length} sent</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;margin:48px auto;max-width:560px;padding:0 20px}h1{font-size:24px}h2{font-size:18px;margin:40px 0 0}li{margin-top:12px}small{opacity:.7}button{font:inherit;padding:8px 14px;margin:0 4px 8px 0}</style><h1>Test controls</h1><p>This page is not a part of Regular Staff. A script plays the agent and the people who answer. No real email leaves this computer.</p><h2>The three jobs</h2><ul>${jobs.join('')}</ul><h2><span data-count>${outbox.length}</span> sent by the stand-in Gmail</h2><ol>${mails.join('')}</ol>`;
  }

  private seed(services: AreaServices): string[] {
    const { database, config } = services;
    const now = services.clock.nowUnix();
    this.directory = connection_paths(config.db_path).directory;
    const player = (this.player = new TrialPlayer({
      ...{ database, clock: services.clock, core: services.conversationSystem! },
      ...{
        registry: this.registry,
        save: (...mail) => this.save(...mail, services.clock.nowUnix()).card_id,
      },
    }));
    database.write((tx) => {
      for (const [account_id, account] of Object.entries(ACCOUNTS))
        add_stand_in_account(tx, { account_id, ...account, now });
    });
    return [...TRIAL_JOBS, ...TRIAL_EMAILS.map(job_of)].map((job, index) =>
      database.write((tx) => {
        const id = this.create(tx, job, now + index);
        player.add(id, job, conversation_of(id));
        const card_id = player.file_first(tx, id, now + index);
        if (job.account_changed) write_draft(tx, { ...read_draft(tx, card_id), state: 'ended' });
        return id;
      }),
    );
  }
  private create(tx: TransactionSql, { title, brief, steps }: TrialJob, now: number): string {
    const preset = workflow_from_preset(configured_worker_type_registry().require('coding'));
    const [first, last] = [preset.stages[0]!, preset.stages.at(-1)!];
    const field = ({ id }: TrialStep) => id.replace(/^needs_/, '');
    return apply(tx, 'create', {
      ...{ title, brief, principal: OWNER, now, title_max_chars: 200 },
      ...{ worker_type: null, employee_backend: 'codex', employee_launch_model: 'sample-primary' },
      workflow: {
        ...{ ...preset, specialist_skill: null },
        fields: [
          preset.fields[0]!,
          ...steps.map((step) => ({ id: field(step), label: step.label })),
        ],
        stages: [
          first,
          ...steps.map((step) => ({
            ...{ ...stage_of_step(step), gating_field: field(step) },
            ...{ is_terminal: false, ownership_mode: 'worker' as const },
          })),
          last,
        ],
      },
      stage_reviewers: Object.fromEntries([
        [first.id, null],
        ...steps.map(({ id, kind }) => [id, kind === 'review' ? OWNER : null]),
      ]),
    }).id;
  }
  private save(tx: TransactionSql, ticket_id: string, email: TrialMail, now: number): Draft {
    const { gmail, directory } = this;
    const { account = 'main', reply_to } = email;
    const to = String(email.input.to);
    if (email.on_send === 'refuse') gmail!.refuses_mail_to.add(to);
    if (email.on_send === 'go_silent') gmail!.goes_silent.add(to);
    const threadId = randomUUID();
    if (reply_to) {
      const { hours_ago = 17, ...message } = reply_to;
      const internalDate = String((now - hours_ago * 3600) * 1000);
      gmail!.threads.set(threadId, [{ ...message, internalDate }]);
    }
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
    insert_draft(tx, draft, {
      conversation_id: conversation_of(ticket_id),
      ...{ requester_kind: 'ticket', requester_id: ticket_id, created_at: now },
    });
    return draft;
  }
}
