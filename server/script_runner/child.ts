/** The private child entrypoint receives no database or credential-key capability. */
import { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { ScriptFailure } from './child_contracts.ts';
import type { ChildHelpers, HelperFactory } from './child_contracts.ts';
import { script_fault } from './contracts.ts';
import type { ScriptFault, ScriptLimits } from './contracts.ts';
import { parse_runtime_json, stringify_runtime_json } from './json.ts';

const output = new Socket({ fd: 3, readable: true, writable: true });
const input = createInterface({ input: output });
let sequence = 0;
const pending = new Map<number, { resolve(value: unknown): void; reject(reason: unknown): void }>();
function send(value: unknown): void {
  output.write(stringify_runtime_json(value) + '\n');
}
function freeze(value: unknown): unknown {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function call(op: string, values: Record<string, unknown>): Promise<unknown> {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ op, id, ...values });
  });
}
let initialized = false;
input.on('line', (line) => {
  const message = parse_runtime_json(line) as Record<string, unknown>;
  if (!initialized) {
    initialized = true;
    void execute(message);
    return;
  }
  const waiter = pending.get(message.id as number);
  if (!waiter) process.exit(1);
  pending.delete(message.id as number);
  if (message.failure) waiter.reject(new ScriptFailure(message.failure as ScriptFault));
  else waiter.resolve(message.value);
});
input.on('close', () => process.exit(1));
async function execute(config: Record<string, unknown>): Promise<void> {
  const factory = (await import(config.helpers_url as string)) as { default: HelperFactory };
  const cpu = process.cpuUsage();
  const kit: ChildHelpers = factory.default({
    context: freeze(config.context),
    limits: config.limits as ScriptLimits,
    call,
    freeze,
  });
  let result: ScriptFault | null = null;
  let value: unknown;
  try {
    const module = await import(config.script_url as string);
    if (
      Object.keys(module).length !== 1 ||
      typeof module.default !== 'function' ||
      Object.prototype.toString.call(module.default) !== '[object AsyncFunction]'
    )
      throw new TypeError();
    const returned: unknown = await module.default(kit.helpers);
    if (pending.size || kit.busy?.()) throw new ScriptFailure(script_fault('malformed_protocol'));
    value = kit.returned?.(returned);
  } catch (error) {
    result =
      error instanceof ScriptFailure
        ? error.detail
        : script_fault('runtime_failure', {
            exception_type:
              error instanceof SyntaxError
                ? 'SyntaxError'
                : error instanceof TypeError
                  ? 'TypeError'
                  : error instanceof ReferenceError
                    ? 'ReferenceError'
                    : error instanceof RangeError
                      ? 'RangeError'
                      : null,
          });
    const sourceLine =
      error instanceof Error ? /source\.mjs:(\d+)/.exec(error.stack ?? '')?.[1] : undefined;
    if (sourceLine) result.source_line = Number(sourceLine);
    kit.explain?.(error, result);
  }
  const used = process.cpuUsage(cpu);
  send({
    op: 'done',
    failure: result,
    ...(value === undefined || result ? {} : { value }),
    ...(kit.used?.() ?? { request_count: 0, response_bytes: 0 }),
    cpu_milliseconds: Math.trunc((used.user + used.system) / 1000),
  });
}
