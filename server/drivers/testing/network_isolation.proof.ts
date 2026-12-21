/**
 * An offline proof for network isolation of local adapter checks (test-only).
 *
 * Run it with `node server/drivers/testing/network_isolation.proof.ts`.
 *
 * This is a standalone proof, not a counted Vitest case: the server runtime suite sits at its
 * approved case ceiling, and this ticket keeps that ceiling. It mirrors the `*.ts` proof pattern
 * already used for `server/tests/preview_soak.ts` and `installation/testing`.
 *
 * The gate cases use synthetic inputs, so they need no sandbox and prove that each failure keeps
 * the agent from starting. The sandbox cases build one real bubblewrap sandbox and run a synthetic
 * agent, child and grandchild. They are skipped, with a printed note, where bubblewrap or rootless
 * user namespaces are unavailable. Every connection is to a local fixture or to a reserved
 * documentation address with no route, and the sentinels are inert. It never contacts a real
 * external destination and never reads a real credential value.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type BoundaryReport,
  type LaunchGate,
  NetworkBoundaryNotIsolated,
  allowed_payload_environment,
  assert_loopback_only,
  boundary_violations,
  forbidden_environment_names,
  guarded_launch,
} from './network_isolation_boundary.ts';
import {
  PROBE_PATH,
  interpret_outcome,
  run_in_loopback_namespace,
  sandbox_argv,
  sandbox_available,
} from './network_isolation.ts';

const LOOPBACK_ONLY: BoundaryReport = {
  interfaces_inspected: true,
  interfaces: ['lo'],
  loopback_ready: true,
  routes_v4_inspected: true,
  routes_v4: [],
  routes_v6_inspected: true,
  routes_v6: [],
  network_admin_dropped: true,
  payload_environment_names: ['HOME', 'PATH'],
  forbidden_environment: [],
  reachable_sentinel_sockets: [],
};

const failures: string[] = [];
async function step(name: string, body: () => void | Promise<void>): Promise<void> {
  try {
    await body();
    process.stdout.write(`ok    ${name}\n`);
  } catch (error) {
    failures.push(name);
    process.stdout.write(`FAIL  ${name}: ${String((error as Error)?.message ?? error)}\n`);
  }
}

/** A gate whose hooks are scripted, and that records whether the payload started. */
function scripted_gate(options: {
  fixture_ready?: boolean;
  reserved?: string[];
}): LaunchGate & { started: number } {
  const gate = {
    started: 0,
    async confirm_fixture_ready() {
      return options.fixture_ready ?? true;
    },
    async reserved_destinations_reached() {
      return options.reserved ?? [];
    },
    async start_payload() {
      gate.started += 1;
    },
  };
  return gate;
}

async function gate_cases(): Promise<void> {
  await step('a loopback-only boundary has no violations', () => {
    assert.deepEqual(boundary_violations(LOOPBACK_ONLY), []);
  });

  await step('inspection that gathers no evidence is refused, not passed', () => {
    for (const [patch, pattern] of [
      [{ interfaces_inspected: false, interfaces: [] }, /could not inspect network interfaces/],
      [{ interfaces: [] }, /loopback interface is missing/],
      [{ interfaces: ['lo', 'eth0'] }, /non-loopback interface present: eth0/],
      [{ loopback_ready: false }, /loopback is not ready/],
      [{ routes_v4_inspected: false }, /could not inspect IPv4 routes/],
      [{ routes_v4: [{ destination: 'default', device: 'lo' }] }, /non-loopback IPv4 route/],
      [{ routes_v6_inspected: false }, /could not inspect IPv6 routes/],
      [{ routes_v6: [{ destination: 'default', device: 'eth0' }] }, /non-loopback IPv6 route/],
      [{ network_admin_dropped: false }, /CAP_NET_ADMIN is still held/],
      [{ forbidden_environment: ['HTTPS_PROXY'] }, /forbidden environment variable present/],
      [{ reachable_sentinel_sockets: ['/x.sock'] }, /sentinel socket reachable/],
    ] as Array<[Partial<BoundaryReport>, RegExp]>) {
      const violations = boundary_violations({ ...LOOPBACK_ONLY, ...patch });
      assert.ok(
        violations.some((item) => pattern.test(item)),
        `missing ${pattern.source}`,
      );
      assert.throws(
        () => assert_loopback_only({ ...LOOPBACK_ONLY, ...patch }),
        NetworkBoundaryNotIsolated,
      );
    }
  });

  await step('the gate never starts the agent when a check fails', async () => {
    const bad: Array<[BoundaryReport, LaunchGate & { started: number }, RegExp]> = [
      [
        { ...LOOPBACK_ONLY, interfaces_inspected: false, interfaces: [] },
        scripted_gate({}),
        /inspect network interfaces/,
      ],
      [
        { ...LOOPBACK_ONLY, routes_v4: [{ destination: 'default', device: 'eth0' }] },
        scripted_gate({}),
        /IPv4 route/,
      ],
      [LOOPBACK_ONLY, scripted_gate({ fixture_ready: false }), /fixture is not ready/],
      [
        LOOPBACK_ONLY,
        scripted_gate({ reserved: ['192.0.2.1:9'] }),
        /reserved destination reachable/,
      ],
    ];
    for (const [report, gate, pattern] of bad) {
      const violations = await guarded_launch(report, gate);
      assert.ok(
        violations.some((item) => pattern.test(item)),
        `missing ${pattern.source}`,
      );
      assert.equal(gate.started, 0, 'the agent must not start after a failed check');
    }
  });

  await step('the gate starts the agent once when every check passes', async () => {
    const gate = scripted_gate({});
    assert.deepEqual(await guarded_launch(LOOPBACK_ONLY, gate), []);
    assert.equal(gate.started, 1);
  });

  await step('the payload environment keeps only allowed and synthetic names', () => {
    const env = allowed_payload_environment(
      { PATH: '/usr/bin', HOME: '/h', HTTPS_PROXY: 'x', OPENAI_API_KEY: 'x', PWD: '/h' },
      { PANELS_PROBE_SENTINEL: 'inert', SECRET_TOKEN: 'inert', PATH: '/evil' },
      { host: '127.0.0.1', port: 5 },
    );
    assert.deepEqual(Object.keys(env).sort(), [
      'HOME',
      'PANELS_FIXTURE_HOST',
      'PANELS_FIXTURE_PORT',
      'PANELS_PROBE_SENTINEL',
      'PATH',
      'PWD',
    ]);
    assert.equal(env.PATH, '/usr/bin', 'a forbidden override must not win');
    assert.deepEqual(forbidden_environment_names(env), []);
  });

  await step('the sandbox command isolates the network and drops privileges', () => {
    const { command, args } = sandbox_argv('eyJwYXlsb2FkIjpbXX0=');
    assert.equal(command, 'bwrap');
    for (const flag of ['--unshare-net', '--unshare-pid', '--die-with-parent', '--clearenv'])
      assert.ok(args.includes(flag), `missing ${flag}`);
    assert.equal(args[args.indexOf('--cap-drop') + 1], 'ALL');
    assert.ok(args.at(-2)?.includes('network_isolation_bootstrap.ts'));
  });

  await step('a timed-out bootstrap is read as no outcome', () => {
    assert.throws(() => interpret_outcome(null, 'warning only\n'), /no outcome/);
  });
}

async function sandbox_cases(): Promise<void> {
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'panels-isolation-'));
  const sentinel_path = join(scratch, 'sentinel.sock');
  const sentinel = net.createServer((socket) => socket.on('error', () => {}));
  await new Promise<void>((resolve) => sentinel.listen(sentinel_path, resolve));

  try {
    // One run proves isolation for three generations, the filesystem sentinel, and a clean
    // environment. Inert host sentinels and forbidden overrides are passed in and must not arrive.
    process.env.SECRET_TOKEN = 'inert-host-token';
    process.env.CODEX_CONFIG = '/host/inert/config';
    process.env.HTTPS_PROXY = 'http://inert.invalid:9';
    await step(
      'a real sandbox isolates three generations, the filesystem and the environment',
      async () => {
        const outcome = await run_in_loopback_namespace({
          payload: [process.execPath, PROBE_PATH],
          payload_env: {
            PANELS_PROBE_SENTINEL: 'inert-ok',
            SECRET_TOKEN: 'inert',
            PATH: '/evil',
            HTTPS_PROXY: 'x',
          },
          sentinel_sockets: [sentinel_path],
        });
        assert.equal(outcome.refused, false);
        assert.equal(outcome.timed_out, false);
        assert.equal(outcome.payload_exit, 0);
        const boundary = outcome.boundary!;
        assert.equal(boundary.interfaces_inspected, true);
        assert.deepEqual(boundary.interfaces, ['lo']);
        assert.equal(boundary.loopback_ready, true);
        assert.equal(boundary.routes_v4_inspected, true);
        assert.equal(boundary.routes_v6_inspected, true);
        assert.equal(boundary.network_admin_dropped, true);
        assert.deepEqual(boundary.forbidden_environment, []);
        assert.deepEqual(boundary.reachable_sentinel_sockets, []);
        for (const route of [...boundary.routes_v4, ...boundary.routes_v6]) {
          assert.equal(route.device, 'lo');
          assert.notEqual(route.destination, 'default');
        }
        let node = outcome.probe as Record<string, unknown>;
        for (const role of ['agent', 'child', 'grandchild'] as const) {
          assert.equal(node.role, role, `expected ${role}`);
          const checks = node.checks as Record<string, string>;
          assert.equal(checks.loopback_fixture, 'connected');
          assert.equal(checks.synthetic_v4, 'ENETUNREACH');
          assert.notEqual(checks.synthetic_v6, 'connected');
          assert.notEqual(checks.synthetic_v6, 'ETIMEDOUT');
          if (role === 'agent') {
            const names = node.env_names as string[];
            assert.ok(names.includes('PANELS_PROBE_SENTINEL'), 'the synthetic input must arrive');
            for (const forbidden of ['SECRET_TOKEN', 'CODEX_CONFIG', 'HTTPS_PROXY'])
              assert.ok(!names.includes(forbidden), `${forbidden} must not reach the agent`);
          }
          node = (node[role === 'agent' ? 'child' : role === 'child' ? 'grandchild' : 'end'] ??
            {}) as Record<string, unknown>;
        }
      },
    );

    await step('a bounded wait reaps a hanging descendant', async () => {
      const started = Date.now();
      const outcome = await run_in_loopback_namespace(
        { payload: [process.execPath, PROBE_PATH], payload_env: { PANELS_PROBE_HANG: '1' } },
        { timeout_ms: 2500 },
      );
      assert.equal(outcome.timed_out, true, 'the hanging run must time out');
      assert.ok(Date.now() - started < 20000, 'the wait must be bounded');
    });
  } finally {
    await new Promise<void>((resolve) => sentinel.close(() => resolve()));
    delete process.env.SECRET_TOKEN;
    delete process.env.CODEX_CONFIG;
    delete process.env.HTTPS_PROXY;
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await gate_cases();
  if (!sandbox_available()) {
    process.stdout.write(
      'skip  real sandbox: bubblewrap or rootless user namespaces are unavailable here\n',
    );
  } else {
    await sandbox_cases();
  }
  if (failures.length) {
    process.stderr.write(`\n${failures.length} proof step(s) failed: ${failures.join(', ')}\n`);
    process.exit(1);
  }
  process.stdout.write('\nAll network isolation proof steps passed.\n');
}

await main();
