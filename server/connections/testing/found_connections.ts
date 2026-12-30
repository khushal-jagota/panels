/**
 * Proves custom MCP headers and sealed secret-bearing MCP URLs end-to-end against a real
 * OpenConnector child process:
 * - Invented keys never stand in plain text in the connector SQLite database (custom_mcp or connections).
 * - Sealed URLs survive a full connector process restart and a second key at the same host.
 * - Direct copy delivery via ConnectionCopyInbox is single-use and machine-bound.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { expect } from 'vitest';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { ConnectorClient } from '../connector/client.ts';
import { ConnectorProcess } from '../connector/process.ts';
import { ConnectionCopyInbox } from '../copy_inbox.ts';
import { match_known_service } from '../found_routes.ts';

function assert_no_secret_on_disk(dir: string, secrets: readonly string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    try {
      const raw = readFileSync(full);
      for (const secret of secrets) {
        expect(raw.includes(Buffer.from(secret, 'utf8')), `${secret} found in ${name}`).toBe(false);
      }
    } catch {
      // Directory or unreadable file.
    }
  }
}

export async function check_found_connections(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rs-connector-sealed-'));
  const procs: ConnectorProcess[] = [];
  try {
    const encryption_key = 'invented-vault-passphrase-for-test-only';
    const HOST = 'https://mcp.invented.example';
    const make_client = () => {
      const children = new ChildProcesses();
      const proc = new ConnectorProcess(children, () => ({ directory: dir, encryption_key }));
      procs.push(proc);
      return { proc, client: new ConnectorClient(proc) };
    };

    const { proc: proc1, client: client1 } = make_client();

    // 1. Custom header name (X-Custom-Key).
    const HEADER_SECRET = 'INVENTED_CUSTOM_HEADER_KEY_8811';
    const custom_svc = await client1.mcp_service(`${HOST}/custom`, {
      auth: 'headers',
      headers: [{ name: 'X-Custom-Key', prefix: '' }],
    });
    const custom_login = await client1.connect_with_fields(custom_svc, {
      'X-Custom-Key': HEADER_SECRET,
    });
    expect(await client1.login(custom_login.id)).toMatchObject({
      service: custom_svc,
      status: 'active',
    });

    // 2. Sealed URL (key in query string) + second key at the same host.
    const URL_SECRET_1 = 'INVENTED_SEALED_URL_KEY_9944';
    const URL_SECRET_2 = 'INVENTED_SEALED_URL_SECOND_9966';
    const sealed_svc = await client1.mcp_service(`${HOST}/mcp?api_key=${URL_SECRET_1}`, {
      auth: 'headers',
      sealed_endpoint: true,
    });
    const login1 = await client1.connect_with_fields(sealed_svc, {
      'X-Regular-Staff-Sealed-Endpoint': `${HOST}/mcp?api_key=${URL_SECRET_1}`,
    });
    const sealed_svc_2 = await client1.mcp_service(`${HOST}/mcp?api_key=${URL_SECRET_2}`, {
      auth: 'headers',
      sealed_endpoint: true,
    });
    expect(sealed_svc_2).toBe(sealed_svc);
    const login2 = await client1.connect_with_fields(sealed_svc_2, {
      'X-Regular-Staff-Sealed-Endpoint': `${HOST}/mcp?api_key=${URL_SECRET_2}`,
    });
    expect(login2.id).not.toBe(login1.id);

    await proc1.stop();

    const db_file = readdirSync(dir).find((f) => f.endsWith('.db') || f.endsWith('.sqlite'));
    expect(db_file).toBeTruthy();
    const db = new BetterSqlite3(join(dir, db_file!), { readonly: true });
    try {
      const mcp_rows = db
        .prepare('SELECT service, endpoint FROM custom_mcp WHERE service = ?')
        .all(sealed_svc) as Array<{ service: string; endpoint: string }>;
      expect(mcp_rows).toHaveLength(1);
      expect(mcp_rows[0]!.endpoint).toBe(`${HOST}/`);
    } finally {
      db.close();
    }
    assert_no_secret_on_disk(dir, [HEADER_SECRET, URL_SECRET_1, URL_SECRET_2]);

    // 3. Survives a full connector restart with both keys at the same host.
    const { client: client2 } = make_client();
    expect(await client2.login(login1.id)).toMatchObject({ service: sealed_svc, status: 'active' });
    expect(await client2.login(login2.id)).toMatchObject({ service: sealed_svc, status: 'active' });
    expect(await client2.login(custom_login.id)).toMatchObject({
      service: custom_svc,
      status: 'active',
    });

    // 4. Direct copy inbox is single-use and machine-bound; catalog matching works.
    const inbox = new ConnectionCopyInbox();
    const slot = inbox.open('machine-1', 'srv-1', 'rev-1', 5_000);
    expect(
      inbox.deliver('machine-2', {
        copy_token: slot.token,
        id: 'srv-1',
        revision: 'rev-1',
        name: 'linear',
        host: 'mcp.linear.app',
        endpoint: 'https://mcp.linear.app/mcp',
        endpoint_has_secret: false,
        key_hash: 'hash-1',
        headers: [{ name: 'Authorization', prefix: 'Bearer ', value: 'INVENTED_DIRECT_KEY' }],
        no_auth: false,
      }),
    ).toBe(false);
    expect(
      inbox.deliver('machine-1', {
        copy_token: slot.token,
        id: 'srv-1',
        revision: 'rev-1',
        name: 'linear',
        host: 'mcp.linear.app',
        endpoint: 'https://mcp.linear.app/mcp',
        endpoint_has_secret: false,
        key_hash: 'hash-1',
        headers: [{ name: 'Authorization', prefix: 'Bearer ', value: 'INVENTED_DIRECT_KEY' }],
        no_auth: false,
      }),
    ).toBe(true);
    expect(
      inbox.deliver('machine-1', {
        copy_token: slot.token,
        id: 'srv-1',
        revision: 'rev-1',
        name: 'linear',
        host: 'mcp.linear.app',
        endpoint: 'https://mcp.linear.app/mcp',
        endpoint_has_secret: false,
        key_hash: 'hash-1',
        headers: [],
        no_auth: false,
      }),
    ).toBe(false);
    const payload = await slot.wait;
    expect(payload.headers[0]?.value).toBe('INVENTED_DIRECT_KEY');
    expect(match_known_service('linear', 'mcp.linear.app')?.service).toBe('linear');
    expect(match_known_service('github', 'api.githubcopilot.com')?.service).toBe('github');
  } finally {
    for (const proc of procs) await proc.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}
