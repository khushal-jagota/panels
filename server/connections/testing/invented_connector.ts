/** Stands in for the connector in tests. It opens no connection. */
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Connector, ConnectorSettings } from '../connector/process.ts';

type ConnectorAnswer = Awaited<ReturnType<Connector['call']>>;
interface InventedAction {
  readonly name: string;
  readonly operationType: string;
  readonly description: string;
  readonly inputSchema: object;
}
const answer_of = (value: unknown): ConnectorAnswer => ({
  ...{ status: 200, refusal: null, unanswered: false },
  body: JSON.stringify({ success: true, data: value }),
});

/** Answers as the connector does. Its logins are gone when the home opens it with another key. */
export class InventedConnector implements Connector {
  readonly calls: string[] = [];
  /** The login of each action. */
  readonly used: string[] = [];
  readonly logins = new Map<string, { key: string; service: string; person?: string }>();
  accepts = true;
  write_tool = 'add_note';
  /** The one tool that the service refuses, while the login still works. */
  refuses = '';
  /** The one tool that the service does, before the home gets an error that nobody expected. */
  breaks = '';
  /** How each action ends: the status, code, words and details, and what the service said itself. */
  ends: {
    status: number;
    errorCode: string;
    message: string;
    data?: object;
    refused?: number;
  } | null = null;
  /** The person who signs in next, and the ID that the last sign-in used. */
  person = '';
  client = '';
  /** Runs one time, after the connector made the list of its logins and before the home gets it. */
  after_list: (() => Promise<unknown>) | null = null;
  private made = 0;
  private key: string | null = null;
  readonly settings: () => ConnectorSettings;
  constructor(settings: () => ConnectorSettings) {
    this.settings = settings;
  }
  async stop() {
    this.key = null;
  }
  async rest() {
    await this.stop();
  }
  extra_actions: [string, string][] = [];
  private actions(): readonly InventedAction[] {
    return [
      ['list_notes', 'read'],
      ['list_conversations', 'read'],
      [this.write_tool, 'write'],
      ['unlabelled', 'destructive'],
      ...this.extra_actions,
    ].map(([name, operationType]) => ({
      ...{ name: name!, operationType: operationType!, description: name! },
      inputSchema: { type: 'object' },
    }));
  }
  /** What the service answers to an action that it does. */
  private async done(path: string, input: Record<string, unknown>): Promise<ConnectorAnswer> {
    return answer_of({ done: path, sent: input });
  }
  async call(
    _origin: string | null,
    { method, path, headers, body, file }: Parameters<Connector['call']>[1],
  ): Promise<ConnectorAnswer> {
    this.key ??= this.settings().encryption_key;
    if (path === '/api/files' && file) {
      const fileId = crypto.randomUUID().replaceAll('-', '');
      const folder = join(this.settings().directory, 'files');
      await mkdir(folder, { recursive: true });
      await copyFile(file.path, join(folder, fileId));
      return { status: 200, refusal: null, unanswered: false, body: JSON.stringify({ fileId }) };
    }
    const sent = body === null ? {} : JSON.parse(body);
    const login = (id: string) => ({
      id,
      service: this.logins.get(id)!.service,
      status: 'active',
      alias: id,
      authType: 'custom_credential',
      displayName: this.logins.get(id)!.person ?? 'invented',
      providerAccountId: this.logins.get(id)!.person ?? 'custom_credential',
    });
    const data = (value: unknown): ConnectorAnswer =>
      path.startsWith('/v1/')
        ? answer_of(value)
        : { ...answer_of(null), body: JSON.stringify(value) };
    if (path.startsWith('/api/oauth/configs/')) {
      this.client = sent.clientId;
      return data({});
    }
    if (path.endsWith('/connect'))
      return data({
        connectionRequestId: path.split('/').at(-2),
        authorizationUrl: 'https://invented.example/?state=x',
      });
    if (path.startsWith('/v1/connection-requests/')) {
      const id = 'login-' + ++this.made;
      const service = path.split('/').at(-1)!;
      this.logins.set(id, { key: this.key, service, person: this.person });
      return data({ status: 'connected', appId: id });
    }
    if (path === '/api/custom-mcp') return data(method === 'GET' ? [] : { service: 'invented' });
    if (path.endsWith('/sync')) return data(this.accepts ? {} : { syncError: 'no' });
    if (method === 'DELETE') {
      this.logins.delete(sent.connectionName);
      return data({});
    }
    if (path.endsWith('/connect/api-key')) {
      const id = 'login-' + ++this.made;
      const service = path.split('/')[3]!;
      this.logins.set(id, { key: this.key, service, person: this.person });
      return data(login(id));
    }
    if (path.endsWith('/connect/custom-credential')) {
      const id = 'login-' + ++this.made;
      const person = this.person || undefined;
      this.logins.set(id, { key: this.key, service: 'invented', person });
      return data(login(id));
    }
    if (path.startsWith('/v1/connections/by-id/')) return data(login(path.split('/').at(-1)!));
    if (path === '/v1/connections') {
      const list = [...this.logins]
        .filter(([, saved]) => saved.key === this.key)
        .map(([id]) => login(id));
      const { after_list } = this;
      this.after_list = null;
      await after_list?.();
      return data(list);
    }
    if (path.startsWith('/api/providers/') || path.startsWith('/v1/actions?')) {
      const actions = this.actions();
      return data(path.startsWith('/api/') ? { actions } : actions);
    }
    if (method === 'POST' && this.logins.has(headers['x-oo-connector-app-id']!)) {
      const called = path.startsWith('/v1/proxy/') ? 'direct' : path.split('.').at(-1)!;
      if (!this.accepts || called === this.refuses)
        return {
          status: 403,
          unanswered: false,
          refusal: { status: this.accepts ? 403 : 401, retry_after: '30' },
          body: JSON.stringify({
            success: false,
            errorCode: 'authorization_failed',
            message: 'You cannot read this one.',
            data: { headers: { link: '<https://invented.example/2>; rel="next"' } },
          }),
        };
      this.calls.push(called);
      this.used.push(headers['x-oo-connector-app-id']!);
      if (called === this.breaks) throw new Error('invented fault');
      if (this.ends) {
        const { status, refused, ...said } = this.ends;
        const body = JSON.stringify({ success: false, ...said });
        const refusal = refused === undefined ? null : { status: refused, retry_after: null };
        return { status, unanswered: false, refusal, body };
      }
      return await this.done(path, sent.input);
    }
    throw new Error(`unexpected ${method} ${path}`);
  }
}
