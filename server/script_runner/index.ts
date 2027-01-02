import { start_script_identity } from '../agent_identity/scripts.ts';
import { ChildProcesses, child_lifetime, signal_child } from '../lifecycle/owned_processes.ts';
import type { ChildProcess } from 'node:child_process';
import type { Duplex } from 'node:stream';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { numeric_value } from '../core/http/numeric_json.ts';
import { with_both_setting_names } from '../core/setting_names.ts';
import { script_fault, UNKNOWN_HOME_ADDRESS } from './contracts.ts';
import type { ScriptAnswer, ScriptFault, ScriptJob, ScriptOutcome } from './contracts.ts';
import { stringify_runtime_json } from './json.ts';

export { script_fault } from './contracts.ts';
export type {
  ScriptAnswer,
  ScriptFault,
  ScriptJob,
  ScriptLimits,
  ScriptMetrics,
  ScriptOperation,
  ScriptOutcome,
} from './contracts.ts';

/** Where an installed home keeps its own command. */
const HOME_COMMANDS = fileURLToPath(new URL('../../bin', import.meta.url));
const RUNNER_FAULTS = ['runtime_failure', 'malformed_protocol', 'budget_exhausted'];
function plain(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('protocol');
  return value as Record<string, unknown>;
}
const CHILD_ENVIRONMENT_KEYS = [
  'TZ',
  'PATH',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
] as const;
/**
 * Runs one trusted script in its own process, with limits. This is not a sandbox: the script has
 * files and network.
 */
export class ScriptRunner {
  private active = new Map<string, () => void>();
  private canceled = new Set<string>();
  /** A script can be due before its home listens, so each run waits for the address. */
  private readonly home_address: Promise<string | null>;
  constructor(home_address: Promise<string | null>) {
    this.home_address = home_address;
  }
  cancel(id: string): void {
    const stop = this.active.get(id);
    if (stop) stop();
    else this.canceled.add(id);
  }
  async run(job: ScriptJob): Promise<ScriptOutcome> {
    const started = performance.now() / 1000;
    const metrics = {
      request_count: 0,
      response_bytes: 0,
      child_output_bytes: 0,
      elapsed_milliseconds: 0,
      script_cpu_milliseconds: 0,
    };
    // The accepted budget covers control frames too; the legacy metric does not.
    let totalOutputBytes = 0;
    let result: ScriptFault | null = null;
    let value: unknown = null;
    let answeredBytes = 0;
    let process: ChildProcess | undefined;
    let directory: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const children = new ChildProcesses();
    let childExited: Promise<void> | undefined;
    const kill = () => {
      if (process) signal_child(process, 'SIGKILL');
    };
    let finish: (fault: ScriptFault | null) => void = () => {};
    let stopped = false;
    let halt = () => {};
    const halted = new Promise<null>((resolve) => (halt = () => resolve(null)));
    const stop = () => {
      stopped = true;
      halt();
      finish(script_fault('interrupted'));
    };
    this.active.set(job.id, stop);
    if (this.canceled.delete(job.id)) stop();
    const identity = job.agent && start_script_identity(job.agent);
    try {
      if (stopped) {
        result = script_fault('interrupted');
        return { fault: result, value: null, metrics };
      }
      directory = await mkdtemp(join(tmpdir(), 'panels-script-'));
      const script = join(directory, 'source.mjs');
      await writeFile(script, job.text, { mode: 0o600 });
      const home_address = await Promise.race([this.home_address, halted]);
      if (stopped) {
        result = script_fault('interrupted');
        return { fault: result, value: null, metrics };
      }
      const remaining = Math.min(job.deadline_monotonic - started, job.limits.wall_seconds);
      if (remaining <= 0) {
        result = script_fault('budget_exhausted', { budget: 'wall_seconds' });
        return { fault: result, value: null, metrics };
      }
      process = children.spawn(
        globalThis.process.execPath,
        [
          `--max-old-space-size=${job.limits.heap_megabytes}`,
          fileURLToPath(new URL('./child.ts', import.meta.url)),
        ],
        {
          cwd: directory,
          env: {
            HOME: directory,
            TMPDIR: directory,
            LANG: 'C.UTF-8',
            ...Object.fromEntries(
              CHILD_ENVIRONMENT_KEYS.flatMap((key) =>
                globalThis.process.env[key] === undefined
                  ? []
                  : [[key, globalThis.process.env[key]]],
              ),
            ),
            PATH: [HOME_COMMANDS, globalThis.process.env.PATH].filter(Boolean).join(':'),
            // A script of a person can read the old name.
            ...with_both_setting_names({
              ...identity?.environment,
              REGULAR_STAFF_SERVER_URL: home_address ?? UNKNOWN_HOME_ADDRESS,
            }),
          },
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        },
      );
      childExited = child_lifetime(process).exited;
      const channel = process.stdio[3] as Duplex;
      const complete = new Promise<ScriptFault | null>((resolve) => {
        let settled = false;
        finish = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const count = (bytes: number, ordinaryOutput: boolean) => {
          totalOutputBytes += bytes;
          if (ordinaryOutput) metrics.child_output_bytes += bytes;
          if (totalOutputBytes > job.limits.output_bytes)
            finish(script_fault('budget_exhausted', { budget: 'output_bytes' }));
        };
        let pending = Buffer.alloc(0);
        const answer = (id: unknown, given: ScriptAnswer): void => {
          if (settled) return;
          const { value = null, fault = null, counted } = given;
          const frame = stringify_runtime_json({ id, value, failure: fault }) + '\n';
          if (counted) {
            answeredBytes += Buffer.byteLength(frame);
            if (answeredBytes > job.limits.response_bytes) {
              finish(script_fault('budget_exhausted', { budget: 'response_bytes' }));
              return;
            }
          }
          channel.write(frame);
        };
        const refuse_protocol = (error: unknown): void => {
          console.warn('script protocol refused', job.id, error);
          finish(script_fault('malformed_protocol'));
        };
        channel.on('data', (chunk: Buffer) => {
          count(chunk.length, false);
          if (settled) return;
          pending = Buffer.concat([pending, chunk]);
          let boundary: number;
          while (!settled && (boundary = pending.indexOf(10)) >= 0) {
            const line = pending.subarray(0, boundary).toString('utf8');
            pending = pending.subarray(boundary + 1);
            try {
              const raw = plain(JSON.parse(line));
              if (raw.op === 'done') {
                for (const [key, wire] of [
                  ['request_count', 'request_count'],
                  ['response_bytes', 'response_bytes'],
                  ['script_cpu_milliseconds', 'cpu_milliseconds'],
                ] as const) {
                  const n = numeric_value(raw[wire]);
                  if (n === undefined || !Number.isInteger(n) || n < 0) throw new Error('metrics');
                  metrics[key] = n;
                }
                if (metrics.response_bytes + answeredBytes > job.limits.response_bytes) {
                  finish(script_fault('budget_exhausted', { budget: 'response_bytes' }));
                  continue;
                }
                // Child diagnostics are allowlisted, never arbitrary exception messages.
                // The helpers remove credential values from the failed reply text.
                let problem: ScriptFault | null = null;
                if (raw.failure !== null) {
                  const f = plain(raw.failure);
                  const code = String(f.code);
                  if (![...RUNNER_FAULTS, ...job.fault_codes].includes(code))
                    throw new Error('failure');
                  const status = numeric_value(f.http_status);
                  const sourceLine = numeric_value(f.source_line);
                  const budget = f.budget === 'response_bytes' ? 'response_bytes' : null;
                  problem = script_fault(code, {
                    budget,
                    response_body:
                      typeof f.response_body === 'string'
                        ? f.response_body.slice(0, job.excerpt_characters)
                        : null,
                    source_line:
                      sourceLine !== undefined &&
                      Number.isInteger(sourceLine) &&
                      sourceLine >= 1 &&
                      sourceLine <= job.text.split('\n').length
                        ? sourceLine
                        : null,
                    http_status:
                      status !== undefined &&
                      Number.isInteger(status) &&
                      status >= 100 &&
                      status <= 599
                        ? status
                        : null,
                    exception_type: [
                      'SyntaxError',
                      'TypeError',
                      'ReferenceError',
                      'RangeError',
                    ].includes(String(f.exception_type))
                      ? (f.exception_type as string)
                      : null,
                  });
                }
                if (problem === null) value = raw.value ?? null;
                finish(problem);
                continue;
              }
              const { op, id, ...values } = raw;
              if (!Number.isInteger(numeric_value(id))) throw new Error('request');
              if (typeof op !== 'string' || !Object.hasOwn(job.operations, op))
                throw new Error('operation');
              const given = job.operations[op]!(values);
              if (given instanceof Promise)
                void given.then((late) => answer(id, late)).catch(refuse_protocol);
              else answer(id, given);
            } catch (error) {
              refuse_protocol(error);
            }
          }
        });
        process!.stdout!.on('data', (chunk: Buffer) => count(chunk.length, true));
        let fatalHeap = false;
        let stderrSuffix = '';
        process!.stderr!.on('data', (chunk: Buffer) => {
          count(chunk.length, true);
          const diagnostic = stderrSuffix + chunk.toString('utf8');
          if (
            diagnostic.includes('JavaScript heap out of memory') ||
            diagnostic.includes('Reached heap limit')
          )
            fatalHeap = true;
          stderrSuffix = diagnostic.slice(-128);
        });
        process!.on('error', (error) => {
          console.error('script process failed', job.id, error);
          finish(script_fault('runtime_failure'));
        });
        process!.on('exit', () => {
          // Read already-readable diagnostics after one poll turn, not after EOF, because a
          // detached descendant can hold the pipes open.
          setImmediate(() =>
            finish(
              fatalHeap
                ? script_fault('budget_exhausted', { budget: 'heap_bytes' })
                : script_fault('runtime_failure'),
            ),
          );
        });
        channel.on('error', (error) => {
          console.error('script channel failed', job.id, error);
          finish(script_fault('runtime_failure'));
        });
        timer = setTimeout(
          () => finish(script_fault('budget_exhausted', { budget: 'wall_seconds' })),
          Math.max(0, (started + remaining - performance.now() / 1000) * 1000),
        );
      });
      channel.write(
        stringify_runtime_json({
          script_url: pathToFileURL(script).href,
          helpers_url: job.helpers.href,
          context: job.context,
          limits: job.limits,
        }) + '\n',
      );
      if (stopped) finish(script_fault('interrupted'));
      result = await complete;
    } catch (error) {
      console.error('script run failed', job.id, error);
      result = script_fault('runtime_failure');
    } finally {
      identity?.close();
      if (timer) clearTimeout(timer);
      kill();
      await childExited;
      // Drain readable bytes once and do not wait for EOF, since a detached descendant can keep
      // the pipes open.
      await new Promise<void>((resolve) => setImmediate(resolve));
      process?.stdio.forEach((stream) => stream?.destroy());
      await children.settled();
      if (directory) await rm(directory, { recursive: true, force: true });
      this.active.delete(job.id);
      metrics.elapsed_milliseconds = Math.trunc((performance.now() / 1000 - started) * 1000);
    }
    if (totalOutputBytes > job.limits.output_bytes)
      result = script_fault('budget_exhausted', { budget: 'output_bytes' });
    metrics.response_bytes += answeredBytes;
    if (metrics.response_bytes > job.limits.response_bytes)
      result = script_fault('budget_exhausted', { budget: 'response_bytes' });
    return { fault: result, value: result === null ? value : null, metrics };
  }
}
