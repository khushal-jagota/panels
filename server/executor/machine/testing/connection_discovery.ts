import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { list_found_connections, read_connection_for_copy } from '../connections/discovery.ts';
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

    const items = list_found_connections({ account_home: home, environment: env });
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

    // 2. Keys in URLs stripped from scan and stale revisions rejected before copy.
    const urlHome = make_home();
    put(
      urlHome,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          urlKey: { url: 'https://mcp.secret.example/v1/mcp?token=INVENTED_URL_SECRET_9944' },
        },
      }),
    );
    const urlItems = list_found_connections({ account_home: urlHome, environment: {} });
    expect(urlItems).toHaveLength(1);
    expect(urlItems[0]!.host).toBe('mcp.secret.example');
    expect(urlItems[0]!.clean_address).toBeNull();
    expect(urlItems[0]!.key_state).toBe('in_address');
    expect(JSON.stringify(urlItems)).not.toContain('INVENTED_URL_SECRET_9944');
    put(
      urlHome,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          urlKey: { url: 'https://mcp.secret.example/v1/mcp?token=INVENTED_DIFFERENT_KEY' },
        },
      }),
    );
    const stale = read_connection_for_copy(
      { account_home: urlHome, environment: {} },
      urlItems[0]!.id,
      urlItems[0]!.revision,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe('changed');

    // 3. Observed runtime tools included in Settings, excluded in setup.
    const rtHome = make_home();
    record_observed_runtime_tools('Claude Code', [
      { program: 'Claude Code', account: 'Claude', name: 'Gmail', kind: 'account_tool' },
    ]);
    expect(
      list_found_connections(
        { account_home: rtHome, environment: {} },
        { include_runtime_tools: true },
      ).some((i) => i.name === 'Gmail' && i.account === 'Claude'),
    ).toBe(true);
    expect(
      list_found_connections(
        { account_home: rtHome, environment: {} },
        { include_runtime_tools: false },
      ),
    ).toHaveLength(0);
  } finally {
    clear_observed_runtime_tools();
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  }
}
