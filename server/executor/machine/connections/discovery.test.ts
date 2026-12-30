import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { list_found_connections, read_connection_for_copy } from './discovery.ts';
import { clear_observed_runtime_tools, record_observed_runtime_tools } from './observed_tools.ts';

const dirs: string[] = [];
function make_home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rs-mcp-discovery-'));
  dirs.push(dir);
  return dir;
}
function put(home: string, rel: string, content: string): void {
  const full = join(home, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

afterEach(() => {
  clear_observed_runtime_tools();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('20-agent MCP discovery and secret safety', () => {
  it('reads invented MCP config files for all 20 supported agent programs', () => {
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

    // 1. Claude Code: user-wide, project-scoped (merged when identical), headersHelper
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

    // 2. Codex: TOML + env fields + inline oauth_client_secret stripped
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

    // 3. Antigravity: serverUrl, unproven var -> elsewhere, authProviderType -> stays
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

    // 4. OpenCode: JSONC + v2 mcp.servers + {env:VAR}
    put(
      home,
      '.config/opencode/opencode.jsonc',
      `// OpenCode comment
      {
        "mcp": {
          "servers": {
            "ocServer": {
              "type": "remote",
              "url": "https://oc.acme.example/mcp",
              "headers": { "X-Token": "{env:INV_OC_TOK}" },
            },
          },
        },
      }`,
    );

    // 5. GitHub Copilot: $VAR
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

    // 6. Grok Build: TOML
    put(
      home,
      '.grok/config.toml',
      '[mcp_servers.grokSrv]\nurl = "https://grok.acme.example/mcp"\n[mcp_servers.grokSrv.headers]\nAuthorization = "Bearer ${INV_GROK_TOK}"\n',
    );

    // 7. Kilo Code: JSONC
    put(
      home,
      '.config/kilo/kilo.jsonc',
      `/* comment */ { "mcp": { "kiloSrv": { "type": "remote", "url": "https://kilo.acme.example/mcp", "headers": { "X-Key": "{env:INV_KILO_TOK}" } } } }`,
    );

    // 8. Cline: inline oauth dropped -> stays; unproven var -> elsewhere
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

    // 9. Kimi Code: bearerTokenEnvVar
    put(
      home,
      '.kimi-code/mcp.json',
      JSON.stringify({
        mcpServers: {
          kimiSrv: { url: 'https://kimi.acme.example/mcp', bearerTokenEnvVar: 'INV_KIMI_TOK' },
        },
      }),
    );

    // 10. Qoder: JSONC + qoder_url -> stays
    put(
      home,
      '.qoder/settings.json',
      `// Qoder settings\n{ "mcpServers": { "qoderManaged": { "url": "https://qoder.acme.example/mcp", "qoder_url": true } } }`,
    );

    // 11. Factory Droid: .factory/mcp.json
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

    // 12. Muse Code: .config/muse/settings.json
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

    // 13. Oh My Pi: !command never executed -> elsewhere + profile glob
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

    // 14. Pi: !command -> elsewhere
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

    // 15. Hermes Agent: YAML
    put(
      home,
      '.hermes/config.yaml',
      'mcp_servers:\n  hermesSrv:\n    url: https://hermes.acme.example/mcp\n    headers:\n      Authorization: "Bearer ${env:INV_HERMES_TOK}"\n',
    );

    // 16. Maki: TOML local program (array command)
    put(
      home,
      '.config/maki/mcp.toml',
      '[mcp.makiLocal]\ncommand = ["npx", "-y", "invented-mcp", "--token=INVENTED_ARG_SECRET"]\n',
    );

    // 17. Mistral Vibe: TOML [[mcp_servers]] list + config.d/*.toml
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

    // 18. Letta Code: agents[].mcpServers list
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

    // 19. Mastra Code: ~/.mastracode/mcp.json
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

    // 20. fx: bearer_token_env + header_env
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

    // Prove ZERO invented secrets appear anywhere in scan output.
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

    // All 20 programs detected.
    const programs = new Set(items.map((i) => i.program));
    expect(programs.size).toBe(20);

    // Project-scoped servers with identical key merged into one row with both folder names.
    const proj = items.find((i) => i.name === 'projApi');
    expect(proj?.projects).toEqual(['garden-site', 'other-app']);

    // Cline oauth dropped -> stays; unproven var -> elsewhere (row shown, never guessed).
    expect(items.find((i) => i.name === 'clineOauth')?.key_state).toBe('stays');
    expect(items.find((i) => i.name === 'clineVar')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'agyUnproven')?.key_state).toBe('elsewhere');

    // Command helpers never executed -> elsewhere.
    expect(items.find((i) => i.name === 'helperSrv')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'ompCmd')?.key_state).toBe('elsewhere');
    expect(items.find((i) => i.name === 'piSrv')?.key_state).toBe('elsewhere');

    // Codex env vars resolve ONLY on copy, and fail with missing_env when unset.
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
    const missing = read_connection_for_copy(
      { account_home: home, environment: {} },
      codexItem.id,
      codexItem.revision,
    );
    expect(missing).toEqual({
      ok: false,
      code: 'missing_env',
      message: 'Its key is not set on this computer.',
    });
  });

  it('detects keys in URLs, strips them from scan, and catches changes before copy', () => {
    const home = make_home();
    put(
      home,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          urlKey: {
            url: 'https://mcp.secret.example/v1/mcp?token=INVENTED_URL_SECRET_9944',
          },
        },
      }),
    );

    const items = list_found_connections({ account_home: home, environment: {} });
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item.host).toBe('mcp.secret.example');
    expect(item.clean_address).toBeNull();
    expect(item.key_state).toBe('in_address');
    expect(JSON.stringify(items)).not.toContain('INVENTED_URL_SECRET_9944');

    // Mutate file before copy -> revision mismatch stops copy cleanly.
    put(
      home,
      '.claude.json',
      JSON.stringify({
        mcpServers: {
          urlKey: {
            url: 'https://mcp.secret.example/v1/mcp?token=INVENTED_DIFFERENT_KEY',
          },
        },
      }),
    );
    const stale = read_connection_for_copy(
      { account_home: home, environment: {} },
      item.id,
      item.revision,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe('changed');
  });

  it('includes observed runtime account tools in Settings but excludes them in setup', () => {
    const home = make_home();
    record_observed_runtime_tools('Claude Code', [
      { program: 'Claude Code', account: 'Claude', name: 'Gmail', kind: 'account_tool' },
    ]);
    const inSettings = list_found_connections(
      { account_home: home, environment: {} },
      { include_runtime_tools: true },
    );
    const inSetup = list_found_connections(
      { account_home: home, environment: {} },
      { include_runtime_tools: false },
    );
    expect(inSettings.some((i) => i.name === 'Gmail' && i.account === 'Claude')).toBe(true);
    expect(inSetup).toHaveLength(0);
  });
});
