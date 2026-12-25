/** The accounts with the state and figures that the screens show, for an agent that must choose. */
import type { FastifyRequest } from 'fastify';
import type { Database } from '../core/database/index.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { usage_refresh_pair_key } from '../conversation/backend_usage/refresh_run.ts';
import {
  BackendPickerResources,
  type picker_cards,
} from '../conversation/snapshot/resource_versions.ts';
import { start_allowance_refresh } from '../conversation/usage/allowance_refresh.ts';
import type { UsageHttpRuntime } from '../conversation/usage/contracts.ts';
import { KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import { list_machines } from '../machines/data.ts';
import type { AccountList, AccountOnMachine } from './contracts.ts';
import { list_accounts } from './index.ts';

const OLD_AFTER_SECONDS = 5 * 60;
const WAIT_MS = 15_000;

type Card = ReturnType<typeof picker_cards>[number];

function read_list(
  runtime: UsageHttpRuntime,
  sql: ReadSql,
  request: FastifyRequest,
  now: number,
): AccountList {
  const backends = runtime.allowance_refresh!.backends;
  const cards = new BackendPickerResources(backends);
  const pending = runtime.backend_state?.usage_refresh.view().pending ?? new Set<string>();
  const machines = list_machines(sql).map((machine) => {
    const { machine_id } = machine;
    const saved = cards
      .capture(sql, request, `/api/conversation/backends?machine_id=${machine_id}`)!
      .read() as { backends: Card[] };
    return {
      ...machine,
      cards: new Map(saved.backends.map((card) => [card.backend_key as string, card])),
      available: backends.machine_backends?.(machine_id)?.available ?? machine.is_home,
    };
  });
  const accounts = KNOWN_BACKEND_INSTANCE_IDS.flatMap((program) => {
    const known = list_accounts(sql, program);
    return known.flatMap(({ account_id, name, is_default }) => {
      const places = machines.flatMap(({ machine_id, name: machine_name, cards, available }) => {
        const card = cards.get(program);
        if (!card?.installed) return [];
        // A card has no `accounts` while its program has one account.
        const account =
          ('accounts' in card
            ? card.accounts?.find((one) => one.account_id === account_id)
            : undefined) ?? card;
        const { cached_usage: figures } = account;
        const observed = figures?.observed_at ?? null;
        const place: AccountOnMachine = {
          machine_id,
          machine_name,
          sign_in: account.readiness.login.state as AccountOnMachine['sign_in'],
          refusal: account.readiness.selectable ? null : account.readiness.reason,
          login: account.identity?.account_label ?? null,
          usage: figures && {
            observed_at: observed,
            age_seconds:
              observed === null
                ? null
                : Math.max(0, Math.floor((now - Date.parse(observed)) / 1000)),
            failure: figures.failure?.reason ?? null,
            windows: figures.windows.map(({ kind, model_id, remaining_percent, resets_at }) => ({
              kind,
              model_id,
              remaining_percent,
              resets_at,
            })),
          },
          answered:
            available &&
            !pending.has(usage_refresh_pair_key({ machine_id, backend_key: program, account_id })),
        };
        return [place];
      });
      // Every program has a first account, also a program that no machine has.
      return places.length || known.length > 1
        ? [{ account_id, program, name, is_default, machines: places }]
        : [];
    });
  });
  return { accounts };
}
const has_old_figures = ({ accounts }: AccountList) =>
  accounts.some(({ machines }) =>
    machines.some(
      ({ usage }) => usage && (usage.age_seconds === null || usage.age_seconds > OLD_AFTER_SECONDS),
    ),
  );

/** Refreshes old figures first and waits for at most 15 seconds. The run continues after that. */
export async function fresh_account_list(
  runtime: UsageHttpRuntime,
  database: Database,
  request: FastifyRequest,
  now: () => number,
): Promise<AccountList> {
  const read = () => database.read((sql) => read_list(runtime, sql, request, now()));
  if (runtime.allowance_refresh !== undefined) {
    const list = read();
    if (!has_old_figures(list)) return list;
  }
  let limit: NodeJS.Timeout | undefined;
  await Promise.race([
    start_allowance_refresh(runtime, database),
    new Promise((resolve) => (limit = setTimeout(resolve, WAIT_MS))),
  ]);
  clearTimeout(limit);
  return read();
}
