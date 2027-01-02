import { NO_RULES } from '../commands.ts';
import { clean_write } from '../secrets.ts';
import type { AgentsLogin, MemoryCommandAnswer, MemoryCommandDescription } from '../contracts.ts';

/** The MCP address of the one GBrain server. Both logins use it. */
export class GBrainClient {
  readonly #address: string;
  readonly #login: string | AgentsLogin;
  /** The pass that GBrain gave for the login. It ends after some time. */
  #pass: { readonly token: string; readonly renew_at: number } | null = null;
  #request = 0;
  /** With a token, or with the login of a client. */
  constructor(port: number, login: string | AgentsLogin) {
    this.#address = `http://127.0.0.1:${port}`;
    this.#login = login;
  }
  async healthy(): Promise<boolean> {
    try {
      return (await fetch(`${this.#address}/health`, { signal: AbortSignal.timeout(3000) })).ok;
    } catch {
      return false;
    }
  }
  async #token(signal?: AbortSignal): Promise<string> {
    if (typeof this.#login === 'string') return this.#login;
    if (this.#pass === null || Date.now() > this.#pass.renew_at) {
      const response = await fetch(`${this.#address}/token`, {
        method: 'POST',
        signal,
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.#login.client_id,
          client_secret: this.#login.client_secret,
        }),
      });
      if (!response.ok) throw new Error(`GBrain gave no pass: ${await response.text()}`);
      const pass = (await response.json()) as { access_token: string; expires_in: number };
      this.#pass = {
        token: pass.access_token,
        renew_at: Date.now() + (pass.expires_in * 1000) / 2,
      };
    }
    return this.#pass.token;
  }
  async #call<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.#address}/mcp`, {
      method: 'POST',
      signal,
      headers: {
        authorization: `Bearer ${await this.#token(signal)}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.#request, method, params }),
    });
    const text = await response.text();
    const event = text.split('\n').find((line) => line.startsWith('data:'));
    const answer = JSON.parse(event ? event.slice(5) : text) as {
      result?: T;
      error?: { message: string };
    };
    if (answer.result === undefined)
      throw new Error(answer.error?.message ?? `GBrain answered with ${response.status}`);
    return answer.result;
  }
  // A settings change that restarts GBrain creates a new client for each login.
  #commands?: Promise<readonly MemoryCommandDescription[]>;
  commands(signal?: AbortSignal): Promise<readonly MemoryCommandDescription[]> {
    return (this.#commands ??= this.#list(signal).catch((error) => {
      this.#commands = undefined;
      throw error;
    }));
  }
  async #list(signal?: AbortSignal): Promise<readonly MemoryCommandDescription[]> {
    const { tools } = await this.#call<{
      tools: {
        name: string;
        description?: string;
        inputSchema: unknown;
        annotations?: { readOnlyHint?: boolean };
      }[];
    }>('tools/list', {}, signal);
    return tools
      .filter((tool) => tool.name !== NO_RULES.command)
      .map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        input_schema: tool.inputSchema,
        only_reads: tool.annotations?.readOnlyHint === true,
      }));
  }
  async use(name: string, input: unknown, signal?: AbortSignal): Promise<MemoryCommandAnswer> {
    if (name === NO_RULES.command) return NO_RULES.answer;
    const args = clean_write(name, input);
    // The caller supplies checksums for the part and the assembled page.
    if (
      name === 'upload_page_part' &&
      (args as { text?: string })?.text !== (input as { text?: string })?.text
    )
      return {
        is_error: true,
        text: 'Remove the secret and start the upload again. The checksums change with the text.',
        notices: [],
      };
    const { content, isError } = await this.#call<{
      content: { type: string; text?: string }[];
      isError?: boolean;
    }>('tools/call', { name, arguments: args }, signal);
    const [text = '', ...notices] = content.map((part) => part.text ?? '');
    return { is_error: isError === true, text, notices };
  }
}
