/** Stands in for the connector and for Gmail. It opens no connection, so no email can leave. */
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Connector, ConnectorSettings } from '../../connections/connector/process.ts';
import { insert_account } from '../../connections/accounts/data.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';

type Call = Parameters<Connector['call']>[1];
type Answer = Awaited<ReturnType<Connector['call']>>;
export interface OutboxMail {
  readonly tool: string;
  readonly input: Record<string, unknown>;
}
const TOOLS = [
  ['send_email', 'write'],
  ['reply_to_thread', 'write'],
  ['fetch_message_by_thread_id', 'read'],
  ['get_profile', 'read'],
];

export class StandInGmail implements Connector {
  /** What a real Gmail would have sent. */
  readonly outbox: OutboxMail[] = [];
  /** Gmail refuses the next email to one of these. */
  readonly refuses = new Set<string>();
  /** Gmail sends the next email to one of these, and then no answer comes back. */
  readonly goes_silent = new Set<string>();
  readonly threads = new Map<string, Record<string, unknown>[]>();
  /** The people whose sign-in works, by the ID of their login. */
  readonly logins: Map<string, string>;
  private readonly settings: () => ConnectorSettings;
  private readonly delay: number;
  private files = 0;
  constructor(
    settings: () => ConnectorSettings,
    o: { logins: ReadonlyMap<string, string>; delay?: number },
  ) {
    this.settings = settings;
    this.logins = new Map(o.logins);
    this.delay = o.delay ?? 0;
  }
  async rest(): Promise<void> {}
  async stop(): Promise<void> {}

  async call(_origin: string | null, { method, path, headers, body, file }: Call): Promise<Answer> {
    const answer = (value: unknown, status = 200): Answer => ({
      ...{ status, refusal: null, unanswered: false },
      body: JSON.stringify(path.startsWith('/v1/') ? { success: true, data: value } : value),
    });
    if (path === '/api/files') {
      const folder = join(this.settings().directory, 'files');
      const fileId = String(++this.files).padStart(32, '0');
      mkdirSync(folder, { recursive: true });
      copyFileSync(file!.path, join(folder, fileId));
      return answer({ fileId });
    }
    if (path === '/api/providers/gmail' || path.startsWith('/v1/actions?')) {
      const actions = TOOLS.map(([name, operationType]) => ({
        ...{ name, operationType, description: name },
        inputSchema: { type: 'object' },
      }));
      return answer(path.startsWith('/api/') ? { actions } : actions);
    }
    if (path === '/v1/connections') return answer([...this.logins.keys()].map(this.login));
    if (path.startsWith('/v1/connections/by-id/'))
      return answer(this.login(path.split('/').at(-1)!));
    const tool = /^\/v1\/actions\/gmail\.(\w+)$/.exec(path)?.[1];
    if (method !== 'POST' || !tool || !this.logins.has(headers['x-oo-connector-app-id'] ?? ''))
      return { ...answer(null, 404), body: JSON.stringify({ message: 'Not in the stand-in.' }) };
    const { input } = JSON.parse(body!) as OutboxMail;
    if (tool === 'fetch_message_by_thread_id')
      return answer({ messages: this.threads.get(String(input.threadId)) ?? [] });
    if (tool !== 'send_email' && tool !== 'reply_to_thread') return answer({});
    await new Promise((resolve) => setTimeout(resolve, this.delay));
    const to = String(input.to);
    if (this.refuses.delete(to))
      return {
        ...{ status: 429, unanswered: false, refusal: { status: 429, retry_after: null } },
        body: JSON.stringify({
          ...{ success: false, errorCode: 'provider_error' },
          message: 'The daily limit for this account is reached. Try again later.',
        }),
      };
    this.outbox.push({ tool, input });
    if (this.goes_silent.delete(to))
      return { status: 504, unanswered: true, refusal: null, body: '{}' };
    return answer({ messageId: `m${this.outbox.length}` });
  }
  private readonly login = (id: string) => ({
    ...{ id, alias: id, service: 'gmail', status: 'active', authType: 'oauth2' },
    ...{ displayName: this.logins.get(id), providerAccountId: this.logins.get(id) },
  });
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
