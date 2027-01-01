/** Runs inside the adapter test's isolated filesystem and loopback network. */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { answer_tools } from '../../../memory/agents/tools.ts';

for (const root of ['.agents', '.codex']) {
  const name = root.slice(1) + '-example';
  const folder = '/scratch/home/' + root + '/skills/' + name;
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    folder + '/SKILL.md',
    `---\nname: ${name}\ndescription: Sample description\n---\nSample instructions.\n`,
  );
}

let first: { catalog: boolean; tools: string[] } | undefined;
const server = createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (!text) {
    res.writeHead(405).end();
    return;
  }
  const request = JSON.parse(text);
  if (req.url === '/memory') {
    const reply = await answer_tools(
      {
        skills_folder: null,
        commands: async () => [],
        use: async () => {
          throw new Error('No command expected');
        },
      },
      request,
    );
    res
      .writeHead(reply ? 200 : 202, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(reply));
    return;
  }
  if (req.url === '/v1/responses') {
    if (!first && text.includes('Example question')) {
      const tools = request.tools
        .map((tool: { name?: string; type: string }) => tool.name ?? tool.type)
        .sort();
      const catalog =
        /SKILL\.md|skills_instructions|agents-example|codex-example|Sample description|Sample instructions/i.test(
          text,
        );
      first = { catalog, tools };
      const item = {
        type: 'tool_search_call',
        call_id: 'search',
        execution: 'client',
        arguments: { query: 'memory list_commands use_command read_skill' },
      };
      const events = [
        { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } },
        { type: 'response.output_item.done', output_index: 0, item },
        {
          type: 'response.completed',
          response: { id: 'resp_1', status: 'completed', output: [item] },
        },
      ];
      res
        .writeHead(200, { 'Content-Type': 'text/event-stream' })
        .end(
          events
            .map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
            .join(''),
        );
      return;
    }
    const search = request.input.find(
      (item: { type: string }) => item.type === 'tool_search_output',
    );
    if (first && search) {
      const commands = search.tools
        .flatMap((group: { name: string; tools: { name: string }[] }) =>
          group.tools.map((tool) => group.name + '.' + tool.name),
        )
        .sort();
      process.stdout.write(JSON.stringify({ ...first, commands }));
    }
  }
  res.writeHead(400).end();
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback');
  const url = 'http://127.0.0.1:' + address.port;
  const args = process.argv
    .slice(2)
    .map((arg) => arg.replace('http://memory.invalid', url + '/memory'));
  args.splice(
    1,
    0,
    '-c',
    'model_provider="fixture"',
    '-c',
    `model_providers.fixture={name="fixture",base_url="${url}/v1",wire_api="responses"}`,
  );
  const child = spawn('/probe/codex', args, {
    env: {
      HOME: '/scratch/home',
      PATH: '/probe:/usr/bin',
      TMPDIR: '/scratch',
      REGULAR_STAFF_MEMORY_PASS: 'example',
    },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin.end('Example question');
  child.on('close', () => server.close());
});
