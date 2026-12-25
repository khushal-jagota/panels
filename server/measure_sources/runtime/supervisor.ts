import type { NumericJSON } from '../../core/http/numeric_json.ts';
import { calendar_date } from '../../measures/logic/dates.ts';
import { validate_coverage } from '../../measures/logic/coverage.ts';
import { float_number } from '../../measures/logic/formulas.ts';
import { parse_result, validate_result } from '../../datasets/logic/validation.ts';
import type { CandidateDatasetResult } from '../../datasets/contracts.ts';
import type { CredentialResolver } from '../../connections/keys/index.ts';
import { PlannerError } from '../../core/contracts.ts';
import { SIGNED_OUT } from '../../connections/contracts.ts';
import { ScriptRunner } from '../../script_runner/index.ts';
import type { ScriptAnswer, ScriptOperation } from '../../script_runner/index.ts';
import type {
  CandidateObservation,
  FailureCode,
  RunAdmission,
  RunFailure,
  RunResult,
  ScriptService,
  ServiceCall,
} from '../contracts.ts';
import { failure, waits_for_user } from '../contracts.ts';
import { FAILED_REPLY_EXCERPT_CHARACTERS } from '../configuration.ts';

const HELPERS = new URL('./helpers.ts', import.meta.url);
/** What the helpers of a chart script can name. */
const HELPER_FAULTS: readonly FailureCode[] = [
  'credential_unavailable',
  'service_failed',
  'signed_out',
  'needs_user',
  'paused',
  'transport_failure',
  'http_error',
  'invalid_json',
  'invalid_output',
];
function plain(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('protocol');
  return value as Record<string, unknown>;
}
function scalar(raw: Record<string, unknown>): NumericJSON<CandidateObservation> {
  if (typeof raw.measure_id !== 'string' || typeof raw.date !== 'string')
    throw new Error('candidate');
  calendar_date(raw.date);
  const value = raw.value === null ? null : float_number(raw.value);
  const reason = raw.unavailable_reason ?? null;
  if (
    (value === null) !== (reason !== null) ||
    (reason !== null &&
      (typeof reason !== 'string' ||
        !['provider_has_no_history', 'provider_has_no_value'].includes(reason)))
  )
    throw new Error('candidate');
  const start = raw.query_start_at ?? null,
    end = raw.query_end_at ?? null,
    limitation = raw.limitation ?? null;
  validate_coverage(start, end, limitation);
  return {
    measure_id: raw.measure_id,
    date: raw.date,
    value,
    unavailable_reason: reason as CandidateObservation['unavailable_reason'],
    query_start_at: start === null ? null : float_number(start),
    query_end_at: end === null ? null : float_number(end),
    limitation: limitation as string | null,
  };
}
/** The script runner with the helpers of a chart script. */
export class Runtime {
  private readonly runner = new ScriptRunner();
  cancel(id: string): void {
    this.runner.cancel(id);
  }
  async execute(
    admission: RunAdmission,
    credentials: CredentialResolver,
    agent_activity?: (query: unknown) => unknown,
    service?: ScriptService,
  ): Promise<RunResult> {
    const { run, limits, deadline_monotonic } = admission;
    const observations: NumericJSON<CandidateObservation[]> = [];
    const datasets: NumericJSON<CandidateDatasetResult[]> = [];
    let ended: RunFailure | null = null;
    const calls = new Set<ServiceCall>();
    const refused = (what: string, error: unknown, code: FailureCode): ScriptAnswer => {
      console.warn(`measure source ${what}`, run.id, error);
      return { fault: failure(code) };
    };
    const operations: Record<string, ScriptOperation> = {
      credential(raw) {
        try {
          const reference = plain(raw.reference);
          if (reference.scheme !== 'local' || typeof reference.name !== 'string')
            throw new Error('credential');
          return { value: credentials.resolve({ scheme: 'local', name: reference.name }).secret };
        } catch (error) {
          return refused('credential unavailable', error, 'credential_unavailable');
        }
      },
      agent_activity({ query }) {
        try {
          if (!agent_activity) throw new Error('agent activity is unavailable');
          return { value: agent_activity(query), counted: true };
        } catch (error) {
          return refused('agent activity refused', error, 'invalid_output');
        }
      },
      service: async (raw) => {
        const answer = await use_service(run.id, service, raw, calls);
        const met = answer.fault as RunFailure | null;
        if (met?.code === 'paused' || (ended === null && waits_for_user(met))) ended = met;
        return answer;
      },
      latest({ measure_id }) {
        if (!run.required_outputs.some((o) => o.measure_id === measure_id))
          return { fault: failure('invalid_output') };
        const prior = admission.previous
          .filter((o) => o.measure_id === measure_id)
          .sort((a, b) => b.date.localeCompare(a.date));
        return { value: prior[0] ?? null };
      },
      record(raw) {
        try {
          if (!run.required_outputs.some((o) => o.measure_id === raw.measure_id))
            throw new Error('output');
          observations.push(scalar(raw));
          return {};
        } catch (error) {
          return refused('output refused', error, 'invalid_output');
        }
      },
      record_dataset(raw) {
        try {
          const parsed = parse_result(raw);
          const output = run.dataset_outputs.find((o) => o.dataset_id === parsed.dataset_id);
          if (!output) throw new Error('output');
          validate_result(output, parsed);
          datasets.push({
            ...parsed,
            query_end_at: float_number(parsed.query_end_at),
            query_start_at:
              parsed.query_start_at === null ? null : float_number(parsed.query_start_at),
            rows: parsed.rows.map((row) => ({
              ...row,
              values: Object.fromEntries(
                Object.entries(row.values).map(([key, value]) => [key, float_number(value)]),
              ),
            })),
          });
          return {};
        } catch (error) {
          return refused('output refused', error, 'invalid_output');
        }
      },
    };
    const { fault, metrics } = await this.runner.run({
      id: run.id,
      text: admission.script_text,
      context: {
        run_id: run.id,
        frozen_at: run.frozen_at,
        required_outputs: run.required_outputs,
        dataset_outputs: run.dataset_outputs,
        history: run.history,
      },
      limits,
      deadline_monotonic,
      helpers: HELPERS,
      operations,
      fault_codes: HELPER_FAULTS,
      excerpt_characters: FAILED_REPLY_EXCERPT_CHARACTERS,
    });
    // The script can catch a fault and end with another one. A pause counts also when it ends well,
    // because its numbers can be incomplete.
    let met = ended as RunFailure | null;
    // The run would start again from its first line, and nothing may change two times.
    if (met?.code === 'paused' && !(await all_read(run.id, service!, calls)))
      met = failure('interrupted');
    const cause = met && (!waits_for_user(met) || fault !== null) ? met : fault;
    return {
      observations: cause === null ? observations : [],
      dataset_results: cause === null ? datasets : [],
      failure: cause && {
        ...failure(cause.code as FailureCode),
        ...cause,
        code: cause.code as FailureCode,
      },
      metrics,
    };
  }
}
async function all_read(
  run_id: string,
  service: ScriptService,
  calls: ReadonlySet<ServiceCall>,
): Promise<boolean> {
  try {
    for (const call of calls) if (!(await service.only_reads(call))) return false;
    return true;
  } catch (error) {
    console.warn('measure source calls are not known as reads', run_id, error);
    return false;
  }
}
/** `calls` keeps each call that the service can have received, also one that still runs. */
async function use_service(
  run_id: string,
  service: ScriptService | undefined,
  raw: Record<string, unknown>,
  calls: Set<ServiceCall>,
): Promise<ScriptAnswer> {
  let value: unknown = null;
  let code: FailureCode = 'service_failed';
  let refused: string | null = null;
  let call: ServiceCall | null = null;
  try {
    if (!service) throw new Error('connected services are unavailable');
    if (typeof raw.account !== 'string' || !(raw.tool === null || typeof raw.tool === 'string'))
      throw new PlannerError(
        'validation',
        'service takes an account, a tool or null, and an input.',
      );
    call = { account: raw.account, tool: raw.tool, input: plain(raw.input) };
    calls.add(call);
    const answer = await service.run(call);
    if (answer.state === 'done') value = answer.result;
    else if (answer.state === 'failed') {
      refused = answer.message;
      if (answer.code === SIGNED_OUT) code = 'signed_out';
    } else {
      code = 'needs_user';
      refused =
        'The User must allow this script first. The request is in the chat of the agent that ran it. Run it again after the answer.';
    }
  } catch (error) {
    console.warn('measure source service refused', run_id, error);
    refused = error instanceof PlannerError ? error.message : 'It could not run.';
    if (error instanceof PlannerError) {
      if (error.code === 'update_in_progress') code = 'paused';
      // The permissions of the account refuse it, and only the User changes those.
      else if (error.code === 'agent_forbidden') code = 'needs_user';
    }
  }
  // These codes come before anything goes out.
  if (call && ['paused', 'needs_user', 'signed_out'].includes(code)) calls.delete(call);
  return {
    value,
    fault: refused === null ? null : failure(code, { response_body: refused }),
    counted: true,
  };
}
