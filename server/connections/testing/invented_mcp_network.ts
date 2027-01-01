/** The connector process loads this first. Its MCP servers then exist without a real network. */
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';

/** What each host takes. A host that is not here does not exist. */
const takes: Readonly<Record<string, (url: URL, headers: Headers) => number>> = {
  'open.invented.example': () => 200,
  'sign-in.invented.example': () => 401,
  'tools.invented.example': (_, headers) =>
    headers.get('x-key') === 'INVENTED_HEADER_KEY_1' ||
    /^Bearer INVENTED_BEARER_KEY_[12]$/.test(headers.get('authorization') ?? '')
      ? 200
      : 401,
  'address.invented.example': (url) =>
    /^\/s\/INVENTED_address_key_[123]\/mcp$/.test(url.pathname) ? 200 : 404,
};

dns.lookup = (async () => [{ address: '93.184.216.34', family: 4 }]) as never;
syncBuiltinESMExports();
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const status = takes[url.host]?.(url, request.headers);
  if (status === undefined)
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('no host'), { code: 'ENOTFOUND' }),
    });
  if (status !== 200) return new Response('no', { status });
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const { id, method, params } = (await request.json()) as {
    id?: number;
    method: string;
    params?: { protocolVersion?: string };
  };
  if (id === undefined) return new Response(null, { status: 202 });
  // The name of the tool shows which address was asked.
  const result =
    method === 'initialize'
      ? {
          protocolVersion: params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'invented', version: '1' },
        }
      : method === 'tools/list'
        ? {
            tools: [
              {
                name: /_2\//.test(url.pathname) ? 'second_tool' : 'read_notes',
                inputSchema: { type: 'object' },
                annotations: { readOnlyHint: true },
              },
            ],
          }
        : { content: [{ type: 'text', text: 'an invented note' }] };
  return Response.json({ jsonrpc: '2.0', id, result });
};
