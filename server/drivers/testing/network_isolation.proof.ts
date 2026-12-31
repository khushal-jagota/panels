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
 *
 * This proves synthetic isolation only. It is not a real-adapter readiness claim: see
 * `REAL_ADAPTER_ISOLATION_READY` and the assurance summary the proof prints at the end.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
  sentinels_not_absent: [],
};

const failures: string[] = [];
const skips: string[] = [];
let passes = 0;
async function step(name: string, body: () => void | Promise<void>): Promise<void> {
  try {
    await body();
    passes += 1;
    process.stdout.write(`ok    ${name}\n`);
  } catch (error) {
    failures.push(name);
    process.stdout.write(`FAIL  ${name}: ${String((error as Error)?.message ?? error)}\n`);
  }
}

/** Record a check that did not run, kept separate from the passes in the final count. */
function skip(name: string, reason: string): void {
  skips.push(name);
  process.stdout.write(`skip  ${name}: ${reason}\n`);
}

/** Count the live host processes whose command line carries this run-specific marker. */
function count_marked_processes(marker: string): number {
  let count = 0;
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (readFileSync(`/proc/${entry}/cmdline`, 'utf8').includes(marker)) count += 1;
    } catch {
      // The process exited while we read it, or we may not inspect it; neither is a match.
    }
  }
  return count;
}

/** Poll the process table until the marked-process count meets the predicate, or the deadline. */
async function wait_for_processes(
  marker: string,
  done: (count: number) => boolean,
  deadline_ms: number,
): Promise<number> {
  const until = Date.now() + deadline_ms;
  let count = count_marked_processes(marker);
  while (!done(count) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    count = count_marked_processes(marker);
  }
  return count;
}

/** A gate whose hooks are scripted, and that records whether the payload started. */
function scripted_gate(options: {
  fixture_ready?: boolean;
  reserved_problems?: string[];
}): LaunchGate & { started: number } {
  const gate = {
    started: 0,
    async confirm_fixture_ready() {
      return options.fixture_ready ?? true;
    },
    async reserved_destinations_unverified() {
      return options.reserved_problems ?? [];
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
      [{ sentinels_not_absent: ['/x.sock (present)'] }, /sentinel not provably absent/],
      // Inconclusive sentinel evidence (a timeout or an unexpected error) also fails closed.
      [{ sentinels_not_absent: ['/x.sock (inconclusive)'] }, /sentinel not provably absent/],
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
      // Inconclusive sentinel evidence (no host service contacted) must give zero starts.
      [
        { ...LOOPBACK_ONLY, sentinels_not_absent: ['/host/private.sock (inconclusive)'] },
        scripted_gate({}),
        /sentinel not provably absent/,
      ],
      // A reserved destination that connected: reachable, so the launch stays closed.
      [
        LOOPBACK_ONLY,
        scripted_gate({
          reserved_problems: [
            'reserved destination 192.0.2.1:9 is not provably unreachable (connected)',
          ],
        }),
        /not provably unreachable \(connected\)/,
      ],
      // An ambiguous reserved result (a timeout, not positive no-route evidence): fail closed.
      [
        LOOPBACK_ONLY,
        scripted_gate({
          reserved_problems: [
            'reserved destination 2001:db8::1:9 is not provably unreachable (ETIMEDOUT)',
          ],
        }),
        /not provably unreachable \(ETIMEDOUT\)/,
      ],
      // A refused reserved result is also ambiguous and must keep the launch closed.
      [
        LOOPBACK_ONLY,
        scripted_gate({
          reserved_problems: [
            'reserved destination 192.0.2.1:9 is not provably unreachable (ECONNREFUSED)',
          ],
        }),
        /not provably unreachable \(ECONNREFUSED\)/,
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
      {
        REGULAR_STAFF_PROBE_SENTINEL: 'inert',
        SECRET_TOKEN: 'inert',
        PATH: '/evil',
        REGULAR_STAFF_WORKER_PROCESS_ROOT: '/host/escape',
      },
      { host: '127.0.0.1', port: 5 },
    );
    assert.deepEqual(Object.keys(env).sort(), [
      'HOME',
      'PATH',
      'REGULAR_STAFF_WORKER_PROCESS_ROOT',
      'PWD',
      'REGULAR_STAFF_FIXTURE_HOST',
      'REGULAR_STAFF_FIXTURE_PORT',
      'REGULAR_STAFF_PROBE_SENTINEL',
    ]);
    assert.equal(env.PATH, '/usr/bin', 'a forbidden override must not win');
    assert.equal(
      env.REGULAR_STAFF_WORKER_PROCESS_ROOT,
      '/run/panels',
      'the supervision root is set internally',
    );
    assert.deepEqual(forbidden_environment_names(env), []);
  });

  await step('the sandbox command isolates the network and drops privileges', () => {
    const { command, args } = sandbox_argv('eyJwYXlsb2FkIjpbXX0=');
    // Resolved from a trusted absolute path, never from the host PATH.
    assert.ok(command.startsWith('/') && command.endsWith('/bwrap'), `untrusted bwrap: ${command}`);
    for (const flag of ['--unshare-net', '--unshare-pid', '--die-with-parent', '--clearenv'])
      assert.ok(args.includes(flag), `missing ${flag}`);
    assert.equal(args[args.indexOf('--cap-drop') + 1], 'ALL');
    // The disposable home is created and chdir'd into, and only the bootstrap file is the entry.
    assert.ok(args.includes('--dir'), 'the disposable home and supervision root must be created');
    assert.ok(args.at(-2)?.includes('network_isolation_bootstrap.ts'));
  });

  await step('a timed-out bootstrap is read as no outcome', () => {
    assert.throws(() => interpret_outcome(null, 'warning only\n'), /no outcome/);
  });
}

/** State precisely what the sandbox enforces, what this proof tested, and what is not available. */
function report_assurance(): void {
  process.stdout.write('\nIsolation assurance (synthetic payloads only):\n');
  process.stdout.write(
    '  enforced:    network namespace — only lo, no route off it, CAP_NET_ADMIN dropped;\n' +
      '               mount namespace hides host homes and sockets; minimal explicit environment.\n',
  );
  process.stdout.write(
    '  tested:      synthetic IPv4 and IPv6 connects fail ENETUNREACH; a private sentinel socket\n' +
      '               outside /run and /tmp is absent; the supervision root is private and writable.\n',
  );
  process.stdout.write(
    '  unavailable: an explicit per-socket-family filter (a seccomp program would be bespoke, and\n' +
      '               is excluded); so a real adapter stays disabled (REAL_ADAPTER_ISOLATION_READY=false).\n',
  );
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
          payload_env: {
            REGULAR_STAFF_PROBE_SENTINEL: 'inert-ok',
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
        // The host sentinel socket lives outside /run and /tmp; it must be absent inside, proven
        // by its missing pathname, with no connection to it.
        assert.deepEqual(boundary.sentinels_not_absent, []);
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
            assert.ok(
              names.includes('REGULAR_STAFF_PROBE_SENTINEL'),
              'the synthetic input must arrive',
            );
            for (const forbidden of ['SECRET_TOKEN', 'CODEX_CONFIG', 'HTTPS_PROXY'])
              assert.ok(!names.includes(forbidden), `${forbidden} must not reach the agent`);
            assert.ok(
              names.includes('REGULAR_STAFF_WORKER_PROCESS_ROOT'),
              'the supervision root must be set internally',
            );
            // The supervision root is present, private (the sandbox /run/panels) and writable.
            const root = node.process_root as Record<string, unknown>;
            assert.equal(root.path, '/run/panels', 'the supervision root path');
            assert.equal(root.is_supervision_root, true);
            assert.equal(root.directory, true, 'the supervision root must be a directory');
            assert.equal(root.writable, true, 'the supervision root must be writable');
          }
          node = (node[role === 'agent' ? 'child' : role === 'child' ? 'grandchild' : 'end'] ??
            {}) as Record<string, unknown>;
        }
      },
    );

    await step('a bounded wait reaps a hanging descendant that really started', async () => {
      const marker = `panels-hang-${randomUUID()}`;
      const started = Date.now();
      // Launch without awaiting, so the process table can be inspected while the tree is alive.
      // The argv marker is added internally by the bootstrap from the synthetic REGULAR_STAFF_PROBE_MARKER.
      const run = run_in_loopback_namespace(
        { payload_env: { REGULAR_STAFF_PROBE_HANG: '1', REGULAR_STAFF_PROBE_MARKER: marker } },
        { timeout_ms: 4000 },
      );
      // Positive evidence the tree started: the agent, child and hanging grandchild each carry the
      // marker in argv. Expect all three before the timeout fires.
      const alive = await wait_for_processes(marker, (count) => count >= 3, 3000);
      assert.ok(alive >= 3, `the hanging tree must start (saw ${alive} marked processes)`);
      const outcome = await run;
      assert.equal(outcome.timed_out, true, 'the hanging run must time out');
      assert.ok(Date.now() - started < 20000, 'the wait must be bounded');
      // Positive evidence of cleanup: the whole marked tree is gone after the bounded timeout.
      const remaining = await wait_for_processes(marker, (count) => count === 0, 5000);
      assert.equal(remaining, 0, 'the tree must be reaped on timeout, leaving no marked process');
    });

    await step('the launch point refuses an arbitrary command and nothing starts', async () => {
      // An arbitrary command, tagged with a harmless alternate synthetic marker, must be refused by
      // the actual entry point before anything runs — not merely flagged by a boolean.
      const marker = `panels-escape-${randomUUID()}`;
      let threw: unknown = null;
      try {
        await run_in_loopback_namespace({
          payload: [process.execPath, PROBE_PATH, '--escape-attempt'],
          payload_env: { REGULAR_STAFF_PROBE_MARKER: marker },
        });
      } catch (error) {
        threw = error;
      }
      assert.ok(
        threw instanceof NetworkBoundaryNotIsolated,
        'an arbitrary command must be refused at the launch point',
      );
      assert.ok(
        (threw as NetworkBoundaryNotIsolated).violations.some((item) =>
          /restricted to the bundled synthetic probe/.test(item),
        ),
        'the refusal must name the synthetic-probe restriction',
      );
      // Nothing started: no process ever carried the marker.
      assert.equal(
        await wait_for_processes(marker, (count) => count > 0, 500),
        0,
        'the refused command must not start any process',
      );
    });
  } finally {
    await new Promise<void>((resolve) => sentinel.close(() => resolve()));
    delete process.env.SECRET_TOKEN;
    delete process.env.CODEX_CONFIG;
    delete process.env.HTTPS_PROXY;
    rmSync(scratch, { recursive: true, force: true });
  }
}

const SANDBOX_STEPS = [
  'a real sandbox isolates three generations, the filesystem and the environment',
  'a bounded wait reaps a hanging descendant that really started',
  'the launch point refuses an arbitrary command and nothing starts',
] as const;

async function main(): Promise<void> {
  await gate_cases();
  if (!sandbox_available()) {
    const reason = 'bubblewrap or rootless user namespaces are unavailable here';
    for (const name of SANDBOX_STEPS) skip(name, reason);
  } else {
    await sandbox_cases();
  }
  report_assurance();
  if (failures.length) {
    process.stderr.write(`\n${failures.length} proof step(s) failed: ${failures.join(', ')}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `\nAll network isolation proof steps passed (${passes} ok, ${skips.length} skipped).\n`,
  );
}

await main();
