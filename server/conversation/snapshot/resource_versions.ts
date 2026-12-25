import { list_accounts } from '../../agent_accounts/index.ts';
import { list_readings, read_account } from '../account_readings/index.ts';
import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../../resource_versions/contracts.ts';
import { home_machine_id } from '../../machines/home.ts';
import { read_ticket } from '../../tickets/data/index.ts';
import { read_machine } from '../../machines/data.ts';
import { machine_can_run, machine_takes_accounts } from '../../executor/machine_drivers.ts';
import { read_presence } from '../../executor/home_presence_store.ts';
import { judge_presence } from '../../executor/logic/presence.ts';
import { MACHINE_AWAY_DIAGNOSIS, empty_machine_snapshot } from '../../executor/catalog_relay.ts';
import { backend_card_state } from '../backend_state.ts';
import { account_json, snapshot_json, type BackendCard } from './presentation.ts';
import type { BackendHttpRuntime, BackendSnapshot } from './contracts.ts';

/** Each account of a program that has several, as one machine last said. Without several: nothing. */
function card_accounts(
  runtime: BackendHttpRuntime,
  sql: ReadSql,
  machine_id: string,
  card: BackendCard,
) {
  const program = card.backend_key;
  const accounts = list_accounts(sql, program);
  if (accounts.length < 2) return {};
  const readings = new Map(
    list_readings(sql, { program })
      .filter((row) => row.machine_id === machine_id)
      .map((row) => [row.account_id, row]),
  );
  const state = backend_card_state(sql, runtime.backend_state?.usage_refresh.view() ?? null);
  const takes_accounts = machine_takes_accounts(sql, machine_id);
  return {
    accounts: accounts.map((account) =>
      account_json(
        account,
        card,
        account.account_id === program
          ? null
          : {
              snapshot: readings.get(account.account_id)?.snapshot ?? null,
              machine_too_old: takes_accounts ? null : read_machine(sql, machine_id).name,
              state,
              driver: runtime.driver_of(program),
              machine_id,
            },
      ),
    ),
  };
}
export function picker_cards(
  runtime: BackendHttpRuntime,
  sql: ReadSql,
  machine_id: string,
  cards: readonly BackendCard[],
) {
  const used = new Set(
    sql
      .all<{ backend_key: string }>(
        'SELECT DISTINCT backend_key FROM conversations WHERE machine_id = ?',
        [machine_id],
      )
      .map((row) => row.backend_key),
  );
  return cards.map((card) => ({
    ...card,
    used_in_conversation: used.has(card.backend_key),
    ...card_accounts(runtime, sql, machine_id, card),
  }));
}

export function backend_resource_key(
  selection: { machine_id: string } | { ticket_id: string },
  home: string,
): string {
  if ('ticket_id' in selection)
    return `/api/conversation/backends?ticket_id=${encodeURIComponent(selection.ticket_id)}`;
  return (
    '/api/conversation/backends' +
    (selection.machine_id === home ? '' : `?machine_id=${encodeURIComponent(selection.machine_id)}`)
  );
}
export class BackendPickerResources implements ResourceProvider {
  private readonly runtime: BackendHttpRuntime;
  constructor(runtime: BackendHttpRuntime) {
    this.runtime = runtime;
  }
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    const url = new URL(key, 'http://panels.invalid');
    if (url.pathname !== '/api/conversation/backends') return null;
    if (
      [...url.searchParams.keys()].some((name) => !['ticket_id', 'machine_id'].includes(name)) ||
      url.searchParams.size > 1
    )
      return null;
    const ticket_id = url.searchParams.get('ticket_id');
    const machine_id =
      ticket_id === null
        ? (url.searchParams.get('machine_id') ?? home_machine_id(sql))
        : read_ticket(sql, ticket_id).machine_id;
    read_machine(sql, machine_id);
    const presence = read_presence(sql, machine_id);
    const present = judge_presence(presence, Date.now()).presence === 'present';
    const advertised = new Set(presence?.lease?.driver_kinds ?? []);
    const state = backend_card_state(sql, this.runtime.backend_state?.usage_refresh.view() ?? null);
    const sources: string[] = [];
    const backends = this.runtime.backend_ids.map((backend_key) => {
      const reading = read_account(sql, { machine_id, backend_key, account_id: backend_key });
      const snapshot: BackendSnapshot | null = reading.snapshot
        ? reading.snapshot
        : this.runtime.machine_backends === undefined
          ? this.runtime.backend_snapshots.retained(backend_key)
          : null;
      sources.push(reading.source);
      const driver = this.runtime.driver_of(backend_key);
      const saved =
        driver?.client.machine_named && !machine_can_run(advertised, backend_key)
          ? {
              ...empty_machine_snapshot(backend_key),
              diagnoses: [driver.manifest.status_recipe.missing_binary_diagnosis],
            }
          : (snapshot ?? empty_machine_snapshot(backend_key));
      const facts =
        this.runtime.machine_backends === undefined
          ? {
              can_sign_in: this.runtime.sign_in(backend_key) !== null,
              reports_allowance_usage: this.runtime.reports_allowance_usage(backend_key),
            }
          : reading.abilities
            ? reading.abilities
            : { can_sign_in: false, reports_allowance_usage: false };
      const answer =
        this.runtime.machine_backends !== undefined && !present
          ? { ...saved, diagnoses: [...saved.diagnoses, MACHINE_AWAY_DIAGNOSIS] }
          : saved;
      return snapshot_json(answer, state, { driver, ...facts }, machine_id);
    });
    const body = { backends: picker_cards(this.runtime, sql, machine_id, backends) };
    const revision = createHash('sha256')
      .update(JSON.stringify([machine_id, present, sources, body]))
      .digest('hex');
    return { revision, read: () => body };
  }
}
