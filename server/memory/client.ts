/** The MCP address of the one GBrain server. Its commands and their fields pass unchanged. */
export interface MemoryCommandAnswer {
  readonly is_error: boolean;
  readonly text: string;
}
export interface MemoryCommandDescription {
  readonly name: string;
  readonly description: string;
  readonly input_schema: unknown;
}
export class GBrainClient {
  readonly #address: string;
  readonly #token: string;
  #request = 0;
  constructor(port: number, token: string) {
    this.#address = `http://127.0.0.1:${port}`;
    this.#token = token;
  }
  async healthy(): Promise<boolean> {
    try {
      return (await fetch(`${this.#address}/health`, { signal: AbortSignal.timeout(3000) })).ok;
    } catch {
      return false;
    }
  }
  async #call<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.#address}/mcp`, {
      method: 'POST',
      signal,
      headers: {
        authorization: `Bearer ${this.#token}`,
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
  async commands(signal?: AbortSignal): Promise<readonly MemoryCommandDescription[]> {
    const { tools } = await this.#call<{
      tools: { name: string; description?: string; inputSchema: unknown }[];
    }>('tools/list', {}, signal);
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      input_schema: tool.inputSchema,
    }));
  }
  async use(name: string, input: unknown, signal?: AbortSignal): Promise<MemoryCommandAnswer> {
    const { content, isError } = await this.#call<{
      content: { type: string; text?: string }[];
      isError?: boolean;
    }>('tools/call', { name, arguments: input }, signal);
    return {
      is_error: isError === true,
      text: content.map((part) => part.text ?? '').join(''),
    };
  }
}
