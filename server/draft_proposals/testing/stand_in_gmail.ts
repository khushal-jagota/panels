/** Stands in for Gmail behind the invented connector. It opens no connection, so no email can leave. */
import { readFileSync } from 'node:fs';
import type { ConnectorSettings } from '../../connections/connector/process.ts';
import { insert_account } from '../../connections/accounts/data.ts';
import { input_refusal } from '../../connections/drafts/input_rules.ts';
import { answer_of, InventedConnector } from '../../connections/testing/invented_connector.ts';
import type {
  ConnectorAnswer,
  InventedAction,
} from '../../connections/testing/invented_connector.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';

export interface OutboxMail {
  readonly tool: string;
  readonly input: Record<string, unknown>;
}
/** The real tools, with the real rules for their input. */
const { actions: GMAIL } = JSON.parse(
  readFileSync(
    new URL(
      '../../node_modules/@oomol-lab/open-connector/assets/open-connector/catalog/apps/gmail.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { actions: InventedAction[] };

export class StandInGmail extends InventedConnector {
  /** What a real Gmail would have sent. */
  readonly outbox: OutboxMail[] = [];
  /** Gmail refuses the next email to one of these. */
  readonly refuses_mail_to = new Set<string>();
  /** Gmail sends the next email to one of these, and then no answer comes back. */
  readonly goes_silent = new Set<string>();
  readonly threads = new Map<string, Record<string, unknown>[]>();
  /** The people who are signed in at the start, by the ID of their login. */
  private readonly people: Map<string, string>;
  private readonly delay: number;
  constructor(
    settings: () => ConnectorSettings,
    o: { logins: ReadonlyMap<string, string>; delay?: number },
  ) {
    super(settings);
    this.people = new Map(o.logins);
    this.delay = o.delay ?? 0;
  }
  override async call(...asked: Parameters<InventedConnector['call']>): Promise<ConnectorAnswer> {
    for (const [id, person] of this.people)
      this.logins.set(id, { key: this.settings().encryption_key, service: 'gmail', person });
    this.people.clear();
    return await super.call(...asked);
  }
  protected override actions(): readonly InventedAction[] {
    return GMAIL;
  }
  protected override async done(
    path: string,
    input: Record<string, unknown>,
  ): Promise<ConnectorAnswer> {
    const tool = path.split('.').at(-1)!;
    const refused = (status: number, errorCode: string, message: string): ConnectorAnswer => ({
      ...{ status, unanswered: false, refusal: { status, retry_after: null } },
      body: JSON.stringify({ success: false, errorCode, message }),
    });
    const refusal = input_refusal(GMAIL.find(({ name }) => name === tool)?.inputSchema, input);
    if (refusal !== null) return refused(400, 'invalid_input', refusal);
    if (tool === 'fetch_message_by_thread_id')
      return answer_of({ messages: this.threads.get(String(input.threadId)) ?? [] });
    if (tool !== 'send_email' && tool !== 'reply_to_thread') return answer_of({});
    await new Promise((resolve) => setTimeout(resolve, this.delay));
    const to = String(input.to);
    if (this.refuses_mail_to.delete(to))
      return refused(
        429,
        'provider_error',
        'The daily limit for this account is reached. Try again later.',
      );
    this.outbox.push({ tool, input });
    if (this.goes_silent.delete(to))
      return { status: 504, unanswered: true, refusal: null, body: '{}' };
    return answer_of({ messageId: `m${this.outbox.length}` });
  }
}

/** An account that the stand-in answers for. `login` is null after a sign-out, and `off` names tools. */
export function add_stand_in_account(
  tx: TransactionSql,
  o: { account_id: string; name: string; login: string | null; off?: string[]; now: number },
): void {
  insert_account(tx, {
    ...{ account_id: o.account_id, service: 'gmail', service_name: 'Gmail' },
    ...{ connector_service: 'gmail', mcp_address: null, connector_id: o.login },
    ...{ provider_account_id: o.name, name: o.name, auth_type: 'oauth2' },
    ...{ sealed_setup: null, sealed_login: null },
    ...(o.off ? { permission: 'custom', custom_base: 'changes' } : { permission: 'changes' }),
    state: o.login ? 'active' : 'signed_out',
    ...{ stopped_at: o.login ? null : o.now, checked_at: o.now },
    ...{ created_at: o.now, updated_at: o.now },
  });
  for (const tool of o.off ?? [])
    tx.run("INSERT INTO connection_tool_choices(account_id,tool,choice) VALUES(?,?,'off')", [
      o.account_id,
      tool,
    ]);
}
