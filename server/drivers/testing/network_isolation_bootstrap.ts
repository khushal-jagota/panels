/**
 * The top process inside the bubblewrap sandbox (test-only).
 *
 * Bubblewrap has already given it a loopback-only network, a filesystem whitelist, a minimal
 * environment and no capabilities. This builds the payload environment from an allow-list, reads
 * the boundary, and runs the shared gate: it starts the agent only after the isolation, route,
 * fixture-readiness and reserved-destination checks pass. It prints one JSON outcome line, and it
 * never falls back to the host network.
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import {
  type IsolationOutcome,
  type IsolationRequest,
  type LaunchGate,
  NO_ROUTE_CODES,
  RESERVED_DESTINATIONS,
  allowed_payload_environment,
  connect_outcome,
  guarded_launch,
  read_boundary,
} from './network_isolation_boundary.ts';

function emit(outcome: IsolationOutcome): void {
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
}

async function main(): Promise<void> {
  const request = JSON.parse(
    Buffer.from(process.argv[2] ?? '', 'base64').toString('utf8'),
  ) as IsolationRequest;

  const base_env = allowed_payload_environment(process.env, request.payload_env);
  const boundary = await read_boundary({
    payload_env: base_env,
    sentinel_sockets: request.sentinel_sockets ?? [],
  });

  let fixture: net.Server | null = null;
  let fixture_port: number | null = null;
  let payload_exit: number | null = null;
  let probe: unknown = null;

  const gate: LaunchGate = {
    async confirm_fixture_ready(): Promise<boolean> {
      if (request.start_loopback_fixture === false) return true;
      fixture = net.createServer((socket) => socket.on('error', () => {}));
      try {
        await new Promise<void>((resolve, reject) => {
          fixture!.once('error', reject);
          fixture!.listen(0, '127.0.0.1', resolve);
        });
      } catch {
        return false;
      }
      fixture_port = (fixture.address() as net.AddressInfo).port;
      return (await connect_outcome({ host: '127.0.0.1', port: fixture_port })) === 'connected';
    },
    async reserved_destinations_unverified(): Promise<string[]> {
      const no_route = new Set<string>(NO_ROUTE_CODES);
      const problems: string[] = [];
      for (const destination of RESERVED_DESTINATIONS) {
        const outcome = await connect_outcome(destination);
        if (!no_route.has(outcome))
          problems.push(
            `reserved destination ${destination.host}:${destination.port} is not provably unreachable (${outcome})`,
          );
      }
      return problems;
    },
    async start_payload(): Promise<void> {
      const env = allowed_payload_environment(
        process.env,
        request.payload_env,
        fixture_port !== null ? { host: '127.0.0.1', port: fixture_port } : undefined,
      );
      const [command, ...args] = request.payload;
      if (!command) throw new Error('The isolation payload is empty.');
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'], env });
      let output = '';
      child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
      payload_exit = await new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => resolve(code));
      });
      try {
        probe = JSON.parse(output.trim());
      } catch {
        probe = { raw: output.trim() };
      }
    },
  };

  const violations = await guarded_launch(boundary, gate);
  if (fixture) await new Promise<void>((resolve) => fixture!.close(() => resolve()));
  emit({
    refused: violations.length > 0,
    violations,
    boundary,
    fixture_port,
    payload_exit,
    probe,
    timed_out: false,
  });
}

main().catch((error: unknown) => {
  process.stderr.write(`${String((error as Error)?.stack ?? error)}\n`);
  process.exit(17);
});
