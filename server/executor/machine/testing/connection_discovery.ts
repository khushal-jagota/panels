import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { OldCopyOff } from '../../../conversation/contracts.ts';
import { url_needs_sealing } from '../../../connections/address_fingerprint.ts';
import { found_items, prepare_copy, scan_servers } from '../connections/discovery.ts';
import type { ExtractedServer, ScanRequest } from '../connections/discovery.ts';
import { ConnectionReader } from '../connections/reader.ts';
import { OldCopies } from '../connections/old_copies.ts';
import {
  clear_observed_runtime_tools,
  list_observed_runtime_tools,
  record_observed_runtime_tools,
} from '../connections/observed_tools.ts';

function put(home: string, rel: string, content: string): void {
  const full = join(home, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function list_found_connections(
  request: ScanRequest,
  { include_runtime_tools = true }: { include_runtime_tools?: boolean } = {},
) {
  const steps = [...scan_servers(request)];
  const servers = steps.flatMap((step) => (step.step === 'server' ? [step.server] : []));
  const unreadable = steps.flatMap((step) => (step.step === 'unreadable' ? [step.program] : []));
  return {
    items: found_items(servers, include_runtime_tools ? list_observed_runtime_tools() : []),
    unreadable_programs: [...new Set(unreadable)].sort(),
  };
}
function read_connection_for_copy(request: ScanRequest, id: string, revision: string) {
  let found: ExtractedServer | null = null;
  for (const step of scan_servers(request))
    if (step.step === 'server' && step.server.id === id) found ??= step.server;
  return prepare_copy(found, revision, request.environment);
}

/** Gap: a read waits for a question of macOS. The service, a copy and a stop must not wait. */
export async function check_waiting_read(): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'rs-mcp-waiting-'));
  const pipe = join(home, 'pipe');
  const starts = join(home, 'starts');
  const pids = () => (existsSync(starts) ? readFileSync(starts, 'utf8').trim().split('\n') : []);
  const alive = (pid: string) => {
    try {
      return process.kill(Number(pid), 0);
    } catch {
      return false;
    }
  };
  execFileSync('mkfifo', [pipe]);
  const server = { url: 'https://tools.invented.example/mcp', headers: { 'X-Key': '${TOKEN}' } };
  const projects = { [join(home, 'Documents/slow')]: {}, [join(home, 'quick')]: {} };
  put(home, '.claude.json', JSON.stringify({ mcpServers: { garden: server }, projects }));
  put(home, '.codex/config.toml', '[mcp_servers.shed]\nurl = "https://shed.invented.example/mcp"');
  const reader = new ConnectionReader(
    home,
    { TOKEN: 'INVENTED_WAITING_KEY' },
    {
      entry: fileURLToPath(new URL('./blocked_read_main.ts', import.meta.url)),
      look_milliseconds: 2_500,
    },
  );
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 10);
  try {
    const [first, second] = await Promise.all([reader.look(), reader.look()]);
    const waiting = { program: 'Claude Code', folder: 'slow' };
    expect(first).toMatchObject({ waiting, unreadable_programs: [] });
    expect(second.waiting).toEqual(waiting);
    expect(first.servers.map(({ name }) => name).sort()).toEqual(['garden', 'shed']);
    expect(JSON.stringify(first)).not.toMatch(/TOKEN|INVENTED|https:/);
    expect((await reader.look()).waiting).toEqual(waiting);
    expect(pids()).toHaveLength(1);

    const { id, revision } = first.servers.find(({ name }) => name === 'garden')!;
    expect(await reader.copy(id, revision)).toMatchObject({
      ok: true,
      headers: [{ name: 'X-Key', value: 'INVENTED_WAITING_KEY' }],
    });
    expect(await reader.copy('gone', revision)).toMatchObject({ ok: false, code: 'changed' });
    // A thread of the service that stands still for a moment is normal under load. Seconds are not.
    expect(longest).toBeLessThan(1_500);

    // The person answers. The same look ends, and the next one is new.
    writeFileSync(pipe, 'yes');
    expect(await reader.look()).toMatchObject({ waiting: null });
    const before_stop = reader.look();
    while (pids().length < 4 || !alive(pids().at(-1)!)) await delay(20);
    await delay(200);
    const waits = pids().at(-1)!;
    const stopped = performance.now();
    reader.stop();
    expect(performance.now() - stopped).toBeLessThan(500);
    await expect(before_stop).rejects.toThrow('stopped too early');
    expect(alive(waits)).toBe(false);
  } finally {
    clearInterval(beat);
    reader.stop();
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Gap: a run gets a name that is not an old copy, or misses one that the person added later. A file
 * that changed must never stop a run, so a name that no program accepts stays out.
 */
export async function check_old_copies(): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'rs-old-copies-'));
  const file = join(home, 'state/old-copies.json');
  mkdirSync(dirname(file));
  const linear = { url: 'https://mcp.linear.app/mcp' };
  const with_key = { ...linear, headers: { Authorization: 'Bearer INVENTED_OLD_COPY_KEY' } };
  const shed = { url: 'https://shed.invented.example/mcp' };
  const settings = (servers: object, projects = {}) =>
    put(home, '.claude.json', JSON.stringify({ mcpServers: servers, projects }));
  settings({ linear, 'my tasks/v1.2': with_key, 'a,b': linear, shed });
  put(home, '.codex/config.toml', '[mcp_servers.Linear]\ncommand = "linear-mcp"\n');
  put(home, '.grok/config.toml', '');
  const runs: { backend_key: string; folder: string; old_copies_off: OldCopyOff[] }[] = [];
  const keeping: string[] = [];
  const open = () =>
    new OldCopies({
      ...{ file, account_home: home, reader: new ConnectionReader(home, {}) },
      ...{ keeping_programs: async () => keeping, runs: () => runs },
    });
  const connected = {
    ...{ machine_id: 'here', accounts: [{ service: 'linear', copied_from: [] }] },
  };
  const project = join(home, 'code/garden');
  const names = (copies: OldCopies, backend: string, folder = home, at_home = connected) =>
    copies.off_for(backend, folder, at_home).map(({ name }) => name);
  try {
    let copies = open();
    expect(names(copies, 'claude')).toEqual([]);
    // The first run starts with the old copy. The look after it is enough for the second one.
    copies.started('claude', project);
    await copies.settled();
    expect(names(copies, 'claude', project)).toEqual(['linear', 'my tasks/v1.2']);
    expect(names(copies, 'codex')).toEqual([]);
    const { servers } = await copies.look();
    expect(copies.off_for('codex', home, connected)).toEqual([{ name: 'Linear', kind: 'local' }]);
    expect(names(copies, 'claude', home, { ...connected, accounts: [] })).toEqual([]);

    // The page: a name that no rule can hold, and a run that started before the connection.
    runs.push({ backend_key: 'claude', folder: project, old_copies_off: [] });
    const row = async (name: string, program = 'Claude Code') =>
      (await copies.describe(found_items(servers, []))).find(
        (item) => item.name === name && item.program === program,
      )!;
    expect(await row('linear')).toMatchObject({ old_copy: 'off', in_a_run: true });
    expect(await row('a,b')).toMatchObject({ old_copy: 'stays' });
    expect((await row('Linear', 'Codex')).in_a_run).toBeUndefined();
    runs[0]!.old_copies_off.push({ name: 'linear', kind: 'remote' });
    expect((await row('linear')).in_a_run).toBeUndefined();
    // Another program of this kind also loads the file of Claude Code.
    expect(await row('linear', 'Grok Build')).toMatchObject({
      ...{ borrowed: true, old_copy: 'tools_refused' },
    });
    keeping.push('Codex');
    expect(await row('Linear', 'Codex')).toMatchObject({ old_copy: 'stays' });

    // The service of the computer starts again. Then the person moves the server to one project.
    await copies.settled();
    copies = open();
    expect(names(copies, 'claude')).toEqual(['linear', 'my tasks/v1.2']);
    settings({ shed });
    put(project, '.mcp.json', JSON.stringify({ mcpServers: { tasks: linear, shed: linear } }));
    copies.started('claude', join(project, 'src'));
    copies.started('claude', join(project, 'src'));
    await copies.settled();
    expect(names(copies, 'claude', join(project, 'src'))).toEqual(['shed', 'tasks']);
    expect(names(copies, 'claude')).toEqual([]);
    expect(names(copies, 'codex')).toEqual(['Linear']);

    // A run can work outside the home folder, for example on another disk.
    const disk = mkdtempSync(join(tmpdir(), 'rs-old-copies-disk-'));
    put(disk, '.mcp.json', JSON.stringify({ mcpServers: { 'Linear 2': shed, Linear: linear } }));
    copies.started('claude', join(disk, 'src'));
    await copies.settled();
    expect(names(copies, 'claude', join(disk, 'src'))).toEqual(['Linear']);
    rmSync(disk, { recursive: true, force: true });

    // A file that does not open keeps its names, and a file without the server gives them back.
    put(home, '.codex/config.toml', 'not valid === [ toml');
    copies.started('codex', home);
    await copies.settled();
    expect(names(copies, 'codex')).toEqual(['Linear']);
    put(home, '.codex/config.toml', '');
    await copies.look();
    expect(names(copies, 'codex')).toEqual([]);
    expect(names(copies, 'claude', project)).toEqual(['shed', 'tasks']);
    await copies.settled();
    expect(readFileSync(file, 'utf8')).not.toContain('INVENTED_OLD_COPY_KEY');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export function check_connection_discovery(): void {
  const dirs: string[] = [];
  const make_home = () => {
    const dir = mkdtempSync(join(tmpdir(), 'rs-mcp-discovery-'));
    dirs.push(dir);
    return dir;
  };
  try {
    // 1. All 20 supported agent programs with invented files and keys.
    const home = make_home();
    const env = {
      INV_CODEX_TOK: 'INVENTED_CODEX_ENV_101',
      INV_CODEX_HDR: 'INVENTED_CODEX_HDR_102',
      INV_OC_TOK: 'INVENTED_OC_ENV_103',
      INV_COPILOT_TOK: 'INVENTED_COPILOT_ENV_104',
      INV_GROK_TOK: 'INVENTED_GROK_ENV_105',
      INV_KILO_TOK: 'INVENTED_KILO_ENV_106',
      INV_KIMI_TOK: 'INVENTED_KIMI_ENV_107',
      INV_DROID_TOK: 'INVENTED_DROID_ENV_108',
      INV_MUSE_TOK: 'INVENTED_MUSE_ENV_109',
      INV_HERMES_TOK: 'INVENTED_HERMES_ENV_110',
      INV_VIBE_TOK: 'INVENTED_VIBE_ENV_111',
      INV_LETTA_TOK: 'INVENTED_LETTA_ENV_112',
      INV_MASTRA_TOK: 'INVENTED_MASTRA_ENV_113',
      INV_FX_TOK: 'INVENTED_FX_ENV_114',
    };

    put(
      home,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          linear: {
            type: 'http',
            url: 'https://mcp.linear.app/mcp',
            headers: { Authorization: 'Bearer INVENTED_CLAUDE_KEY_001' },
          },
          helperSrv: {
            type: 'http',
            url: 'https://helper.acme.example/mcp',
            headersHelper: '/usr/local/bin/make-headers',
          },
        },
        projects: {
          '/work/garden-site': {
            mcpServers: {
              projApi: {
                url: 'https://proj.acme.example/mcp',
                headers: { 'X-API-Key': 'INVENTED_PROJ_KEY_002' },
              },
            },
          },
          '/work/other-app': {
            mcpServers: {
              projApi: {
                url: 'https://proj.acme.example/mcp',
                headers: { 'X-API-Key': 'INVENTED_PROJ_KEY_002' },
              },
            },
          },
        },
      }),
    );
    put(
      home,
      '.codex/config.toml',
      [
        '[mcp_servers.codexApi]',
        'url = "https://codex.acme.example/mcp"',
        'bearer_token_env_var = "INV_CODEX_TOK"',
        '[mcp_servers.codexApi.env_http_headers]',
        'X-Extra = "INV_CODEX_HDR"',
        '[mcp_servers.codexOauth]',
        'url = "https://oauth.codex.example/mcp"',
        'oauth_client_secret = "INVENTED_CODEX_OAUTH_SECRET"',
      ].join('\n'),
    );
    put(
      home,
      '.gemini/config/mcp_config.json',
      JSON.stringify({
        mcpServers: {
          agyUnproven: {
            serverUrl: 'https://agy.acme.example/mcp',
            headers: { Authorization: 'Bearer ${AGY_SECRET}' },
          },
          agyGoogle: {
            serverUrl: 'https://g.acme.example/mcp',
            authProviderType: 'google_default',
          },
        },
      }),
    );
    put(
      home,
      '.config/opencode/opencode.jsonc',
      `// OpenCode comment
      { "mcp": { "servers": { "ocServer": { "type": "remote", "url": "https://oc.acme.example/mcp", "headers": { "X-Token": "{env:INV_OC_TOK}" }, }, }, } }`,
    );
    put(
      home,
      '.copilot/mcp-config.json',
      JSON.stringify({
        mcpServers: {
          copSrv: {
            url: 'https://cop.acme.example/mcp',
            headers: { Authorization: 'Bearer $INV_COPILOT_TOK' },
          },
        },
      }),
    );
    put(
      home,
      '.grok/config.toml',
      '[mcp_servers.grokSrv]\nurl = "https://grok.acme.example/mcp"\n[mcp_servers.grokSrv.headers]\nAuthorization = "Bearer ${INV_GROK_TOK}"\n',
    );
    put(
      home,
      '.config/kilo/kilo.jsonc',
      `/* comment */ { "mcp": { "kiloSrv": { "type": "remote", "url": "https://kilo.acme.example/mcp", "headers": { "X-Key": "{env:INV_KILO_TOK}" } } } }`,
    );
    put(
      home,
      '.cline/data/settings/cline_mcp_settings.json',
      JSON.stringify({
        mcpServers: {
          clineOauth: {
            transport: { url: 'https://cline.acme.example/mcp' },
            oauth: { accessToken: 'INVENTED_CLINE_OAUTH_SECRET' },
          },
          clineVar: {
            url: 'https://clinevar.acme.example/mcp',
            headers: { Authorization: 'Bearer ${env:CLINE_TOK}' },
          },
        },
      }),
    );
    put(
      home,
      '.kimi-code/mcp.json',
      JSON.stringify({
        mcpServers: {
          kimiSrv: { url: 'https://kimi.acme.example/mcp', bearerTokenEnvVar: 'INV_KIMI_TOK' },
        },
      }),
    );
    put(
      home,
      '.qoder/settings.json',
      `// Qoder settings\n{ "mcpServers": { "qoderManaged": { "url": "https://qoder.acme.example/mcp", "qoder_url": true } } }`,
    );
    put(
      home,
      '.factory/mcp.json',
      JSON.stringify({
        mcpServers: {
          droidSrv: {
            url: 'https://droid.acme.example/mcp',
            headers: { Authorization: 'Bearer ${INV_DROID_TOK}' },
          },
        },
      }),
    );
    put(
      home,
      '.config/muse/settings.json',
      JSON.stringify({
        mcp_servers: {
          museSrv: {
            url: 'https://muse.acme.example/mcp',
            headers: { Authorization: 'Bearer ${INV_MUSE_TOK}' },
          },
        },
      }),
    );
    put(
      home,
      '.omp/agent/mcp.json',
      JSON.stringify({
        mcpServers: {
          ompCmd: {
            url: 'https://omp.acme.example/mcp',
            headers: { Authorization: '!echo should-never-run' },
          },
        },
      }),
    );
    put(
      home,
      '.omp/profiles/work/agent/mcp.json',
      JSON.stringify({
        mcpServers: {
          ompProfile: {
            url: 'https://omp-work.acme.example/mcp',
            headers: { 'X-Key': 'INVENTED_OMP_KEY' },
          },
        },
      }),
    );
    put(
      home,
      '.pi/agent/mcp.json',
      JSON.stringify({
        mcpServers: {
          piSrv: {
            url: 'https://pi.acme.example/mcp',
            headers: { Authorization: '!security find-generic-password' },
          },
        },
      }),
    );
    put(
      home,
      '.hermes/config.yaml',
      'mcp_servers:\n  hermesSrv:\n    url: https://hermes.acme.example/mcp\n    headers:\n      Authorization: "Bearer ${env:INV_HERMES_TOK}"\n',
    );
    put(
      home,
      '.config/maki/mcp.toml',
      '[mcp.makiLocal]\ncommand = ["npx", "-y", "invented-mcp", "--token=INVENTED_ARG_SECRET"]\n',
    );
    put(
      home,
      '.vibe/config.toml',
      '[[mcp_servers]]\nname = "vibeSrv"\nurl = "https://vibe.acme.example/mcp"\napi_key_env = "INV_VIBE_TOK"\n',
    );
    put(
      home,
      '.vibe/config.d/extra.toml',
      '[[mcp_servers]]\nname = "vibeExtra"\nurl = "https://vibe2.acme.example/mcp"\n',
    );
    put(
      home,
      '.letta/settings.json',
      JSON.stringify({
        agents: [
          {
            name: 'research-agent',
            mcpServers: [
              {
                name: 'lettaSrv',
                url: 'https://letta.acme.example/mcp',
                headers: { Authorization: 'Bearer ${INV_LETTA_TOK}' },
              },
            ],
          },
        ],
      }),
    );
    put(
      home,
      '.mastracode/mcp.json',
      JSON.stringify({
        mcpServers: {
          mastraSrv: {
            url: 'https://mastra.acme.example/mcp',
            headers: { Authorization: 'Bearer ${INV_MASTRA_TOK}' },
          },
        },
      }),
    );
    put(
      home,
      '.fx/mcp.json',
      JSON.stringify({
        mcpServers: {
          fxSrv: { url: 'https://fx.acme.example/mcp', bearer_token_env: 'INV_FX_TOK' },
        },
      }),
    );

    const { items } = list_found_connections({ account_home: home, environment: env });
    const serialized = JSON.stringify(items);
    for (const secret of [
      'INVENTED_CLAUDE_KEY_001',
      'INVENTED_PROJ_KEY_002',
      'INVENTED_CODEX_OAUTH_SECRET',
      'INVENTED_CLINE_OAUTH_SECRET',
      'INVENTED_OMP_KEY',
      'INVENTED_ARG_SECRET',
      ...Object.values(env),
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(new Set(items.map((i) => i.program)).size).toBe(20);
    expect(items.find((i) => i.name === 'projApi')?.projects).toEqual(['garden-site', 'other-app']);
    expect(items.find((i) => i.name === 'clineOauth')?.key_state).toBe('stays');
    expect(items.find((i) => i.name === 'clineVar')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'agyUnproven')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'helperSrv')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'ompCmd')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'piSrv')?.key_state).toBe('elsewhere');

    const codexItem = items.find((i) => i.name === 'codexApi')!;
    const copied = read_connection_for_copy(
      { account_home: home, environment: env },
      codexItem.id,
      codexItem.revision,
    );
    expect(copied.ok).toBe(true);
    if (copied.ok) {
      expect(copied.headers).toEqual([
        { name: 'Authorization', prefix: 'Bearer ', value: 'INVENTED_CODEX_ENV_101' },
        { name: 'X-Extra', prefix: '', value: 'INVENTED_CODEX_HDR_102' },
      ]);
    }
    expect(
      read_connection_for_copy(
        { account_home: home, environment: {} },
        codexItem.id,
        codexItem.revision,
      ),
    ).toEqual({
      ok: false,
      code: 'missing_env',
      message: 'Its key is not set on this computer.',
      mcp_address: expect.stringMatching(/^https:/),
    });

    // 2. Safe-by-default URL sealing: base64 path, UUID path, mixed-case path, query string -> all sealed.
    expect(
      url_needs_sealing(
        new URL(
          'https://mcp.zapier.com/api/mcp/s/YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY=/mcp',
        ),
      ),
    ).toBe(true);
    expect(
      url_needs_sealing(
        new URL('https://n8n.example.com/mcp/550e8400-e29b-41d4-a716-446655440000'),
      ),
    ).toBe(true);
    expect(
      url_needs_sealing(new URL('https://actions.example.com/u/aB3dE6gH9jK2mN5pQ8rS/sse')),
    ).toBe(true);
    expect(url_needs_sealing(new URL('https://mcp.linear.app/mcp'))).toBe(false);
    expect(url_needs_sealing(new URL('https://tools.acme.example/api/v1/mcp'))).toBe(false);
    // A key can also be short and lowercase.
    expect(url_needs_sealing(new URL('https://tools.acme.example/qhzjkwpvxb/mcp'))).toBe(true);

    const urlHome = make_home();
    put(
      urlHome,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          zapier: {
            url: 'https://mcp.zapier.com/api/mcp/s/YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY=/mcp',
          },
          n8n: { url: 'https://n8n.example.com/mcp/550e8400-e29b-41d4-a716-446655440000' },
          actions: { url: 'https://actions.example.com/u/aB3dE6gH9jK2mN5pQ8rS/sse' },
          noAuthSrv: { url: 'https://open.acme.example/mcp' },
        },
      }),
    );
    const { items: urlItems } = list_found_connections({ account_home: urlHome, environment: {} });
    const urlJson = JSON.stringify(urlItems);
    expect(urlJson).not.toContain('YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY=');
    expect(urlJson).not.toContain('550e8400-e29b-41d4-a716-446655440000');
    expect(urlJson).not.toContain('aB3dE6gH9jK2mN5pQ8rS');
    expect(urlItems.find((i) => i.name === 'zapier')?.key_state).toBe('in_address');
    expect(urlItems.find((i) => i.name === 'n8n')?.key_state).toBe('in_address');
    expect(urlItems.find((i) => i.name === 'actions')?.key_state).toBe('in_address');

    // The person finishes a helper by hand. The answer has no part of an address with a key.
    const helper = items.find((i) => i.name === 'helperSrv')!;
    const by_hand = read_connection_for_copy(
      { account_home: home, environment: env },
      helper.id,
      helper.revision,
    );
    expect(by_hand).toMatchObject({ ok: false, code: 'key_elsewhere' });
    // A server without a key can be copied too.
    const noAuthItem = urlItems.find((i) => i.name === 'noAuthSrv')!;
    expect(noAuthItem.key_state).toBe('none');
    const noAuthCopy = read_connection_for_copy(
      { account_home: urlHome, environment: {} },
      noAuthItem.id,
      noAuthItem.revision,
    );
    expect(noAuthCopy.ok).toBe(true);
    if (noAuthCopy.ok) {
      expect(noAuthCopy.headers).toEqual([]);
      expect(noAuthCopy.endpoint_has_secret).toBe(false);
    }

    // Stale revision rejected before copy.
    const zapierItem = urlItems.find((i) => i.name === 'zapier')!;
    put(
      urlHome,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          zapier: { url: 'https://mcp.zapier.com/api/mcp/s/DIFFERENT_TOKEN_VALUE_HERE/mcp' },
        },
      }),
    );
    const stale = read_connection_for_copy(
      { account_home: urlHome, environment: {} },
      zapierItem.id,
      zapierItem.revision,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe('changed');

    // 3. Symlinked settings folders inside home work; symlinks outside home and broken files report program name only.
    const linkHome = make_home();
    const outsideDir = make_home();
    put(
      outsideDir,
      'outside.json',
      '{"mcpServers":{"leak":{"url":"https://leak.example/mcp","headers":{"Authorization":"Bearer INVENTED_OUTSIDE_SECRET"}}}}',
    );
    put(
      linkHome,
      'dotfiles/opencode/opencode.json',
      JSON.stringify({
        mcp: {
          servers: {
            linkedSrv: {
              url: 'https://linked.acme.example/mcp',
              headers: { 'X-Key': 'INVENTED_LINKED_KEY' },
            },
          },
        },
      }),
    );
    mkdirSync(join(linkHome, '.config'), { recursive: true });
    symlinkSync(join(linkHome, 'dotfiles/opencode'), join(linkHome, '.config/opencode'));
    // The whole folder is a link, as with a folder of dotfiles.
    put(
      linkHome,
      'dotfiles/factory/mcp.json',
      '{"mcpServers":{"linkedFolder":{"url":"https://folder.acme.example/mcp"}}}',
    );
    symlinkSync(join(linkHome, 'dotfiles/factory'), join(linkHome, '.factory'));
    symlinkSync(join(outsideDir, 'outside.json'), join(linkHome, '.claude.json'));
    put(linkHome, '.codex/config.toml', 'not valid === [ toml \n');
    const linkScan = list_found_connections({ account_home: linkHome, environment: {} });
    expect(linkScan.items.some((i) => i.name === 'linkedSrv')).toBe(true);
    expect(linkScan.items.some((i) => i.name === 'linkedFolder')).toBe(true);
    // Claude Code: a link that leaves the home folder. Codex: a broken file.
    expect(linkScan.unreadable_programs).toEqual(['Claude Code', 'Codex']);
    expect(JSON.stringify(linkScan)).not.toContain('INVENTED_OUTSIDE_SECRET');
    expect(JSON.stringify(linkScan)).not.toContain('INVENTED_LINKED_KEY');

    // 4. Project-local `.mcp.json` (Claude) and `.codex/config.toml` (Codex) inside listed project folders.
    const projHome = make_home();
    const claudeProj = join(projHome, 'code/garden-site');
    const codexProj = join(projHome, 'code/orchard');
    put(projHome, '.claude.json', JSON.stringify({ projects: { [claudeProj]: {} } }));
    put(
      projHome,
      'code/garden-site/.mcp.json',
      JSON.stringify({
        mcpServers: {
          gardenDb: {
            url: 'https://garden.acme.example/mcp',
            headers: { 'X-Key': 'INVENTED_GARDEN_KEY' },
          },
        },
      }),
    );
    put(projHome, '.codex/config.toml', `[projects."${codexProj}"]\ntrust_level = "trusted"\n`);
    put(
      projHome,
      'code/orchard/.codex/config.toml',
      'instructions = """\n[mcp_servers.only_a_text]\nurl = "https://text.acme.example/mcp"\n"""\n[mcp_servers.orchardApi]\nurl = "https://orchard.acme.example/mcp"\n[mcp_servers.orchardApi.http_headers]\nX-Key = "INVENTED_ORCHARD_KEY"\n',
    );
    const projScan = list_found_connections({ account_home: projHome, environment: {} });
    expect(projScan.items.find((i) => i.name === 'gardenDb')?.projects).toEqual(['garden-site']);
    expect(projScan.items.find((i) => i.name === 'orchardApi')?.projects).toEqual(['orchard']);
    expect(projScan.items).toHaveLength(2);

    // 5. Observed runtime tools included in Settings, excluded in setup.
    const rtHome = make_home();
    record_observed_runtime_tools('Claude Code', [
      { program: 'Claude Code', account: 'Claude', name: 'Gmail', kind: 'account_tool' },
    ]);
    expect(
      list_found_connections(
        { account_home: rtHome, environment: {} },
        { include_runtime_tools: true },
      ).items.some((i) => i.name === 'Gmail' && i.account === 'Claude'),
    ).toBe(true);
    expect(
      list_found_connections(
        { account_home: rtHome, environment: {} },
        { include_runtime_tools: false },
      ).items,
    ).toHaveLength(0);
  } finally {
    clear_observed_runtime_tools();
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  }
}
