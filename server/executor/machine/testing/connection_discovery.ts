import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import {
  list_found_connections,
  read_connection_for_copy,
  url_needs_sealing,
} from '../connections/discovery.ts';
import { build_found_view, merge_found_views } from '../../../connections/found_routes.ts';
import {
  clear_observed_runtime_tools,
  record_observed_runtime_tools,
} from '../connections/observed_tools.ts';

function put(home: string, rel: string, content: string): void {
  const full = join(home, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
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

    // Server with no key (`none`) IS copyable with `no_auth: true`.
    const noAuthItem = urlItems.find((i) => i.name === 'noAuthSrv')!;
    expect(noAuthItem.key_state).toBe('none');
    const noAuthCopy = read_connection_for_copy(
      { account_home: urlHome, environment: {} },
      noAuthItem.id,
      noAuthItem.revision,
    );
    expect(noAuthCopy.ok).toBe(true);
    if (noAuthCopy.ok) {
      expect(noAuthCopy.no_auth).toBe(true);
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
    symlinkSync(join(outsideDir, 'outside.json'), join(linkHome, '.claude.json'));
    put(linkHome, '.codex/config.toml', 'not valid === [ toml \n');
    const linkScan = list_found_connections({ account_home: linkHome, environment: {} });
    expect(linkScan.items.some((i) => i.name === 'linkedSrv')).toBe(true);
    expect(linkScan.unreadable_programs).toContain('Claude Code');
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
      '[mcp_servers.orchardApi]\nurl = "https://orchard.acme.example/mcp"\n[mcp_servers.orchardApi.http_headers]\nX-Key = "INVENTED_ORCHARD_KEY"\n',
    );
    const projScan = list_found_connections({ account_home: projHome, environment: {} });
    expect(projScan.items.find((i) => i.name === 'gardenDb')?.projects).toEqual(['garden-site']);
    expect(projScan.items.find((i) => i.name === 'orchardApi')?.projects).toEqual(['orchard']);

    // 5. Cross-program/computer deduplication & persisted connected state.
    const dupA = build_found_view(
      {
        id: 'a',
        name: 'acme',
        program: 'Claude Code',
        host: 'tools.acme.example',
        kind: 'remote',
        key_state: 'in_file',
        revision: 'r1',
        key_hash: 'samehash123',
      },
      'm1',
      'MacBook Air',
      new Set(['mcp-key:samehash123']),
    );
    const dupB = build_found_view(
      {
        id: 'b',
        name: 'acme',
        program: 'Codex',
        host: 'tools.acme.example',
        kind: 'remote',
        key_state: 'in_file',
        revision: 'r2',
        key_hash: 'samehash123',
      },
      'm2',
      'VPS 1',
      new Set(['mcp-key:samehash123']),
    );
    const merged = merge_found_views([
      { view: dupA, key_hash: 'samehash123' },
      { view: dupB, key_hash: 'samehash123' },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.programs).toEqual(['Claude Code', 'Codex']);
    expect(merged[0]!.computers).toEqual(['MacBook Air', 'VPS 1']);
    expect(merged[0]!.connected).toBe(true);

    // 6. Observed runtime tools included in Settings, excluded in setup.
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
