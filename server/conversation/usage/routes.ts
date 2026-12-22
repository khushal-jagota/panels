import { selected_machine } from '../snapshot/routes.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
/** Thin HTTP transport for local recorded usage and persisted provider allowances. */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { HttpError } from '../../core/http/errors.ts';
import { scalarQueries } from '../../list_reads/http.ts';
import { calendar_date } from '../../measures/logic/dates.ts';
import { timezone } from './timeZone.ts';
import { UsageReadError, UsageServiceStopped } from './contracts.ts';
import type {
  RecordedUsage,
  UsageHttpRuntime,
  UsageSummary,
  UsageSummaryInput,
} from './contracts.ts';
import { recorded_window_id } from './recorded_windows.ts';
import { presentProviderLimits, type MachineUsageLimits } from './providerLimits.ts';
import { datetime_json } from '../snapshot/presentation.ts';
import { list_machines } from '../../machines/data.ts';
import { is_record as object } from '../../core/records.ts';
import { read_backend_card, read_card_account, usage_covers_backend } from '../backend_state.ts';
import { read_usage_accounts, usage_accounts_json } from '../backend_usage/accounts.ts';
import type { UsageRefreshPair } from '../backend_usage/refresh_run.ts';
import { refresh_backend_usage } from '../snapshot/routes.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';

interface QueryIssue {
  type: string;
  loc: string[];
  msg: string;
  input: unknown;
  ctx?: Record<string, unknown>;
}
function summary_input(raw: Record<string, unknown>): UsageSummaryInput {
  const query = scalarQueries(raw);
  const issues: QueryIssue[] = [];
  const dayPattern = '^\\d{4}-\\d{2}-\\d{2}$';
  for (const name of ['sinceDay', 'untilDay']) {
    const value = query[name];
    if (value === undefined)
      issues.push({ type: 'missing', loc: ['query', name], msg: 'Field required', input: null });
    else if (
      typeof value !== 'string' ||
      /^[\p{Decimal_Number}]{4}-[\p{Decimal_Number}]{2}-[\p{Decimal_Number}]{2}$/u.exec(
        value,
      )?.[0] !== value
    )
      issues.push({
        type: 'string_pattern_mismatch',
        loc: ['query', name],
        msg: `String should match pattern '${dayPattern}'`,
        input: value,
        ctx: { pattern: dayPattern },
      });
  }
  const timeZone = query.timeZone === undefined ? 'UTC' : String(query.timeZone);
  const length = Array.from(timeZone).length;
  if (length < 1 || length > 128) {
    const short = length < 1;
    issues.push({
      type: short ? 'string_too_short' : 'string_too_long',
      loc: ['query', 'timeZone'],
      msg: short
        ? 'String should have at least 1 character'
        : 'String should have at most 128 characters',
      input: timeZone,
      ctx: short ? { min_length: 1 } : { max_length: 128 },
    });
  }
  const resolution = query.resolution === undefined ? 'day' : String(query.resolution);
  if (!['day', 'hour'].includes(resolution))
    issues.push({
      type: 'string_pattern_mismatch',
      loc: ['query', 'resolution'],
      msg: "String should match pattern '^(day|hour)$'",
      input: resolution,
      ctx: { pattern: '^(day|hour)$' },
    });
  if (issues.length !== 0) throw new HttpError(422, issues);
  try {
    timezone(timeZone);
    for (const name of ['sinceDay', 'untilDay']) {
      const value = query[name] as string;
      // Years accept Unicode decimal digits. Two-digit months and leading day
      // alternatives retain the route's ASCII ranges.
      if (
        !/^\p{Decimal_Number}{4}-(?:0[1-9]|1[0-2])-(?:[0-2]\p{Decimal_Number}|3[01])$/u.test(value)
      )
        throw new Error('Invalid calendar date');
      const normalized = value.replace(/\p{Decimal_Number}/gu, (character) => {
        const point = character.codePointAt(0)!;
        let first = point;
        while (first > 0 && /\p{Decimal_Number}/u.test(String.fromCodePoint(first - 1))) first--;
        return String((point - first) % 10);
      });
      calendar_date(normalized);
    }
  } catch {
    throw new HttpError(422, 'Invalid usage date or time zone');
  }
  return {
    sinceDay: query.sinceDay,
    untilDay: query.untilDay,
    timeZone,
    resolution,
    ...(query.sinceTime === undefined ? {} : { sinceTime: query.sinceTime }),
    ...(query.untilTime === undefined ? {} : { untilTime: query.untilTime }),
  } as UsageSummaryInput;
}

export function createUsageRoutes(runtime: UsageHttpRuntime): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const read_home = async (input: UsageSummaryInput): Promise<UsageSummary> => {
      try {
        return await runtime.recorded_usage.readSummary(input);
      } catch (error) {
        if (error instanceof UsageServiceStopped) throw new HttpError(503, error.message);
        if (error instanceof UsageReadError || error instanceof RangeError)
          throw new HttpError(422, error.message);
        throw error;
      }
    };
    /** A joined machine scans its own transcripts and returns only its aggregated buckets. */
    const read_joined = async (
      machine_id: string,
      input: UsageSummaryInput,
    ): Promise<UsageSummary> => {
      const controls = runtime.machine_backends?.(machine_id) ?? null;
      if (controls === null) throw new HttpError(503, 'The selected machine is unavailable.');
      const summary = await controls.request({
        backend_key: '',
        operation: 'read_usage_summary',
        usage_summary_input: { ...input },
      });
      return summary as unknown as UsageSummary;
    };
    // The home's own totals. The iPhone builds that are installed now read this.
    app.get(
      '/summary',
      async (request) => await read_home(summary_input(request.query as Record<string, unknown>)),
    );
    // Recorded usage from every machine: the Usage page reads this. Only `open` and `refresh` ask.
    const recorded = (window_id: string): RecordedUsage => {
      const value = runtime.recorded_windows.view(
        window_id,
        services.database.read((sql) => list_machines(sql)),
      );
      if (value === null) throw new HttpError(404, 'No page has opened this usage window.');
      return value;
    };
    const window_id_of = (raw: unknown) =>
      recorded_window_id(scalarQueries(raw as Record<string, string>));
    /** It answers at once, with each machine that it asks marked as checking. */
    const ask = (raw: unknown, refresh: boolean): RecordedUsage => {
      const input = summary_input(raw as Record<string, unknown>);
      const window_id = window_id_of(raw);
      const machines = services.database.read((sql) => list_machines(sql));
      // Shutdown waits for the reads. The request does not.
      void runtime
        .run(() =>
          runtime.recorded_windows.ask(
            window_id,
            machines.map((machine) => machine.machine_id),
            {
              refresh,
              read: async (machine_id) => {
                if (machine_id !== HOME_MACHINE_ID) return await read_joined(machine_id, input);
                // The home prices its own records. A failed price read does not stop its scan.
                if (refresh)
                  await runtime.recorded_usage
                    .refreshRates()
                    .catch((error: unknown) => console.error('usage rates refresh failed', error));
                return await read_home(input);
              },
              announce: () => runtime.announce(),
            },
          ),
        )
        .catch((error: unknown) => console.error('recorded usage read failed', error));
      return recorded(window_id);
    };
    app.get('/recorded', async (request) => recorded(window_id_of(request.query)));
    app.post('/recorded/open', async (request) => ask(request.query, false));
    app.post('/recorded/refresh', async (request) => ask(request.query, true));
    // Usage by account: the Usage page, the model popover and the iPhone read this.
    const accounts = () => {
      const state = runtime.backend_state;
      const value = services.database.read((sql) =>
        read_usage_accounts(sql, state?.usage_refresh.view() ?? null),
      );
      return usage_accounts_json(value, runtime.backend_ids);
    };
    app.get('/accounts', async () => {
      if (!runtime.conversation_runtime_available)
        throw new HttpError(503, 'the conversation system is unavailable');
      return accounts();
    });
    /**
     * The one refresh: every machine, every backend that Usage covers. A second call joins
     * the run under way. It answers at once, with each account it asks marked as checking.
     * Screens follow the run through the change signal and the accounts read.
     */
    app.post('/refresh', async () => {
      const refresh = runtime.allowance_refresh;
      const state = runtime.backend_state;
      if (!runtime.conversation_runtime_available || refresh === undefined || state === null)
        throw new HttpError(503, 'the conversation system is unavailable');
      const backends = refresh.backends;
      const pairs: UsageRefreshPair[] = [];
      services.database.read((sql) => {
        for (const { machine_id } of list_machines(sql))
          for (const backend_key of runtime.backend_ids) {
            // Without machine controls only this server's own backends can be asked.
            const covered =
              backends.machine_backends === undefined
                ? machine_id === HOME_MACHINE_ID && backends.reports_allowance_usage(backend_key)
                : usage_covers_backend(sql, machine_id, backend_key);
            if (covered) pairs.push({ machine_id, backend_key });
          }
      });
      // Shutdown waits for the run. The request does not.
      void runtime
        .run(() =>
          state.usage_refresh.start(
            pairs,
            async (pair) => {
              const backend_key = pair.backend_key as BackendInstanceId;
              try {
                await refresh_backend_usage(backends, pair.machine_id, backend_key);
              } catch (error) {
                // A refresh that throws read nothing. Keep it as a failure, so no screen calls it new.
                state.keep_failed_usage(
                  {
                    backend_key,
                    outcome: 'failed',
                    detail: error instanceof Error ? error.message : String(error),
                    observed_at: null,
                    windows: [],
                  },
                  pair.machine_id,
                );
                throw error;
              }
            },
            () => runtime.announce(),
          ),
        )
        .catch((error: unknown) => console.error('usage refresh run failed', error));
      return accounts();
    });
    app.get('/limits', async (request) => {
      const every_machine =
        scalarQueries(object(request.query) ? request.query : {}).machine_id === undefined;
      if (!runtime.conversation_runtime_available)
        throw new HttpError(503, 'the conversation system is unavailable');
      if (every_machine) {
        // Every machine's last observation, an unavailable machine's included.
        const readings: MachineUsageLimits[] = [];
        const failures: Record<string, unknown>[] = [];
        const state = runtime.backend_state;
        if (state === null) return { readings, failures };
        for (const machine of services.database.read((sql) => list_machines(sql)))
          for (const backend_key of runtime.backend_ids) {
            if (
              !services.database.read((sql) =>
                usage_covers_backend(sql, machine.machine_id, backend_key),
              )
            )
              continue;
            const failure = state.read_failed_usage(backend_key, machine.machine_id);
            if (failure !== null)
              failures.push({
                machine_id: machine.machine_id,
                machine_name: machine.name,
                backend_key,
                outcome: failure.outcome,
                detail: failure.detail,
                failed_at: datetime_json(failure.failed_at),
              });
            const observation = state.read_usage(backend_key, machine.machine_id);
            if (observation === null) continue;
            // The card owns the account. The copy kept with the figures only says whose they are.
            const { account, card } = services.database.read((sql) => ({
              account: read_card_account(sql, machine.machine_id, backend_key),
              card: read_backend_card(sql, machine.machine_id, backend_key),
            }));
            const current = account ?? observation;
            const previous =
              account !== null &&
              observation.account_label !== null &&
              observation.account_label !== account.account_label
                ? observation.account_label
                : null;
            readings.push({
              machine_id: machine.machine_id,
              machine_name: machine.name,
              backend_key,
              account_label: current.account_label,
              account_detail: current.account_detail,
              previous_account_label: previous,
              card_read_at: card.read_at ? datetime_json(card.read_at) : null,
              card_refresh_failure: card.refresh_failure
                ? {
                    failed_at: datetime_json(card.refresh_failure.failed_at),
                    reason: card.refresh_failure.reason,
                  }
                : null,
              limits: presentProviderLimits(observation),
            });
          }
        return { readings, failures };
      }
      const machine_id = selected_machine({ database: services.database }, request.query);
      if (runtime.backend_state === null) return {};
      const result: Record<string, ReturnType<typeof presentProviderLimits>> = {};
      for (const backend of runtime.backend_ids) {
        const observation = runtime.backend_state.read_usage(backend, machine_id);
        if (observation !== null) result[backend] = presentProviderLimits(observation);
      }
      return result;
    });
    await app.register(async (scope) => {
      // This route ignores the request body, including malformed JSON.
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) =>
        done(null, body),
      );
      scope.post('/rates/refresh', async () => {
        try {
          return await runtime.recorded_usage.refreshRates();
        } catch (error) {
          if (error instanceof UsageServiceStopped) throw new HttpError(503, error.message);
          throw error;
        }
      });
    });
  };
}
