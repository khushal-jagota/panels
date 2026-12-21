/**
 * A synthetic agent for the isolation proof (test-only).
 *
 * It stands in for a real adapter. It probes the boundary, then forks a child, which forks a
 * grandchild, so the proof can see that isolation reaches descendants. Each process connects to
 * the private loopback fixture (a local destination, which must succeed) and to reserved
 * documentation addresses (an isolated synthetic destination with no route, which must fail). It
 * never contacts a real external destination. The agent also reports its environment variable
 * names, so the proof can confirm the environment is clean. With `PANELS_PROBE_HANG=1` the
 * grandchild never exits, so the proof can show the bounded wait reaps a hanging descendant.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RESERVED_DESTINATIONS, connect_outcome } from './network_isolation_boundary.ts';

const SELF = fileURLToPath(import.meta.url);
const ROLES = ['agent', 'child', 'grandchild'] as const;
type Role = (typeof ROLES)[number];

async function boundary_checks(): Promise<Record<string, string>> {
  const host = process.env.PANELS_FIXTURE_HOST ?? '127.0.0.1';
  const port = Number(process.env.PANELS_FIXTURE_PORT ?? '0');
  return {
    loopback_fixture: port > 0 ? await connect_outcome({ host, port }) : 'no-fixture',
    synthetic_v4: await connect_outcome(RESERVED_DESTINATIONS[0]),
    synthetic_v6: await connect_outcome(RESERVED_DESTINATIONS[1]),
  };
}

function run_descendant(role: Role): Promise<unknown> {
  // Carry the run-specific marker in argv (not only the environment) so the proof's host-side
  // process check can see this exact generation in /proc and confirm it was reaped on timeout.
  const marker = process.env.PANELS_PROBE_MARKER;
  const argv = marker ? [SELF, `--panels-marker=${marker}`] : [SELF];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, PANELS_PROBE_ROLE: role },
    });
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', () => {
      try {
        resolve(JSON.parse(output.trim()));
      } catch {
        resolve({ raw: output.trim() });
      }
    });
  });
}

async function run(role: Role): Promise<Record<string, unknown>> {
  if (role === 'grandchild' && process.env.PANELS_PROBE_HANG === '1') {
    setInterval(() => {}, 1 << 30);
    await new Promise(() => {});
  }
  const result: Record<string, unknown> = { role, checks: await boundary_checks() };
  if (role === 'agent') result.env_names = Object.keys(process.env).sort();
  const next = ROLES[ROLES.indexOf(role) + 1];
  if (next) result[next] = await run_descendant(next);
  return result;
}

const role = (process.env.PANELS_PROBE_ROLE as Role) ?? 'agent';
run(role)
  .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
  .catch((error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(19);
  });
