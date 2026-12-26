/**
 * One request to a service that always waits for the User, and goes out one time. "Allow", "No
 * permissions" and Dangerous mode do not send it. The part that shows a draft gets its state here.
 */
import { randomUUID } from 'node:crypto';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { origin_conversation } from '../../request_cards/origin.ts';
import { find_account, read_account } from '../accounts/data.ts';
import { fits } from '../accounts/logic/made_for.ts';
import type { MadeFor } from '../accounts/logic/made_for.ts';
import type { ConnectionCards } from '../cards/index.ts';
import { MAXIMUM_ASKED_INPUT_BYTES } from '../configuration.ts';
import { failed, NO_ANSWER } from '../contracts.ts';
import type { ActionResult, AskedTool } from '../contracts.ts';
import type { ServiceFiles } from '../files/index.ts';
import type { DraftBlock, Permissions, Permit } from '../permissions/index.ts';
import {
  draft_row,
  drafts_in,
  end_interrupted_drafts,
  insert_draft,
  read_draft,
  write_draft,
} from './data.ts';
import type { Draft } from './data.ts';
import { DraftFiles } from './files.ts';
import { input_refusal } from './input_rules.ts';

export { draft_row, drafts_in, drop_draft, read_draft, say_sent } from './data.ts';
export type { Draft, DraftState } from './data.ts';

export interface DraftRequest {
  /** The ID of a connected account. */
  readonly account_id: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
}
export type DraftAnswer =
  { state: 'waits'; card_id: string } | { state: 'not_possible'; reason: string };
export interface DraftsRuntime {
  readonly database: Database;
  readonly cards: Pick<ConnectionCards, 'shield_operation'>;
  readonly files: ServiceFiles;
  readonly directory: string;
  readonly permissions: Pick<Permissions, 'draft_block' | 'permit_for_draft' | 'is_unused'>;
  now(): number;
  perform(permit: Permit): Promise<ActionResult>;
  /** The input rules are null when the home must not read them. */
  tool(account_id: string, name: string): Promise<{ asked: AskedTool; input_schema: unknown }>;
  unsettled_restore(): number | null;
}
/** The login that the card shows. A draft goes out only through the connector. */
export const login_of = ({ provider_account_id, connector_id }: Draft): MadeFor => ({
  provider_account_id,
  connector_id,
  sealed_login: null,
});
function is_other_person(sql: ReadSql, draft: Draft): boolean {
  const account = find_account(sql, draft.account_id);
  return account !== undefined && !fits(login_of(draft), account);
}
export const other_person = (service_name: string): string =>
  `${service_name} was connected again, and it can be another account.`;
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const TRIES = 3;
/** After a message went out, one fault of the database must not hide that. */
export async function save_again<T>(save: () => T): Promise<T> {
  for (let left = TRIES - 1; ; left -= 1)
    try {
      return save();
    } catch (error) {
      if (left === 0) throw error;
      console.error('what happened to a draft was not saved, and is tried again', String(error));
      await wait(500);
    }
}
const CAN_REPEAT: readonly Draft['state'][] = ['failed', 'unknown'];

export class Drafts {
  private readonly runtime: DraftsRuntime;
  private readonly files: DraftFiles;
  private readonly running = new Set<string>();
  constructor(runtime: DraftsRuntime) {
    this.runtime = runtime;
    this.files = new DraftFiles(runtime.directory, runtime.files);
  }

  /** Saves the exact request. Only an agent in its conversation makes a draft. */
  async draft(
    ctx: RequestContext,
    { account_id, tool, input }: DraftRequest,
  ): Promise<DraftAnswer> {
    const { database, cards, files, now, permissions } = this.runtime;
    const { asked, input_schema } = await this.runtime.tool(account_id, tool);
    const refusal = input_schema === null ? null : input_refusal(input_schema, input);
    if (refusal !== null)
      throw new PlannerError(
        'validation',
        `${tool} does not take this input. ${refusal}. See \`panels service tools <account> ${tool}\`.`,
      );
    const named = files.name_files(ctx.principal, input);
    if (Buffer.byteLength(JSON.stringify(named)) > MAXIMUM_ASKED_INPUT_BYTES)
      throw new PlannerError(
        'validation',
        'This request is too large for a person to read. Give each file with `panels service file`.',
      );
    const block = database.read((sql) => permissions.draft_block(sql, account_id, asked));
    if (block) return { state: 'not_possible', reason: block.reason };
    return await cards.shield_operation(async () => {
      const save = (kept: Draft['files']): DraftAnswer =>
        database.write((tx) => {
          const conversation_id = origin_conversation(tx, ctx);
          const account = read_account(tx, account_id);
          const card_id = randomUUID();
          insert_draft(
            tx,
            {
              kind: 'draft',
              card_id,
              service: account.service,
              service_name: account.service_name,
              account_id,
              account_name: account.name,
              provider_account_id: account.provider_account_id,
              connector_id: account.connector_id,
              tool: asked,
              input: named,
              files: kept,
              state: 'waits',
              reason: null,
              sent_at: null,
              note: null,
              replaced_by: null,
            },
            {
              conversation_id,
              requester_kind: ctx.principal.kind,
              requester_id: ctx.principal.id,
              created_at: now(),
            },
          );
          return { state: 'waits', card_id };
        });
      return await this.files.keep(ctx.principal, named, save);
    });
  }
  /** The same request as a new draft, after one that failed or that nobody knows about. */
  repeat_draft(tx: TransactionSql, card_id: string): Draft {
    const { draft, ...row } = draft_row(tx, card_id);
    if (!CAN_REPEAT.includes(draft.state) || draft.replaced_by !== null)
      throw new PlannerError('stale_claim', 'This draft changed. Look at it again.');
    const next: Draft = {
      ...draft,
      card_id: randomUUID(),
      state: 'waits',
      reason: null,
      sent_at: null,
    };
    insert_draft(tx, next, { ...row, created_at: this.runtime.now() });
    draft.replaced_by = next.card_id;
    write_draft(tx, draft);
    return next;
  }

  block(card_id: string): DraftBlock | null {
    const { database, permissions } = this.runtime;
    if (this.runtime.unsettled_restore() !== null)
      return {
        reason: 'Regular Staff checks its accounts after a backup. Try again in a minute.',
        kind: 'checking',
      };
    return database.read((sql) => {
      const { account_id, tool } = read_draft(sql, card_id);
      return permissions.draft_block(sql, account_id, tool);
    });
  }
  /**
   * Only the User sends. "Sending" is saved before anything goes out, and `also` runs in that same
   * transaction, so it can stop the press or add a note. `ended` is the draft after the answer.
   */
  async send_draft(
    ctx: RequestContext,
    card_id: string,
    also: (tx: TransactionSql, draft: Draft) => void = () => undefined,
  ): Promise<{ ended: Promise<Draft> }> {
    if (ctx.principal.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only the User can send this.');
    const block = this.block(card_id);
    if (block) throw new PlannerError('validation', block.reason);
    const { database, cards } = this.runtime;
    return await new Promise((resolve, reject) => {
      // One lease from the press to the saved answer, so an update waits for it.
      const ended = cards.shield_operation(async () => {
        const pressed = database.write((tx) => {
          const draft = read_draft(tx, card_id);
          if (draft.state !== 'waits')
            throw new PlannerError('stale_claim', 'This draft changed. Look at it again.');
          also(tx, draft);
          if (is_other_person(tx, draft)) {
            draft.state = 'ended';
            draft.reason = other_person(draft.service_name);
          } else draft.state = 'sending';
          write_draft(tx, draft);
          return draft;
        });
        if (pressed.state !== 'ended') this.running.add(card_id);
        resolve({ ended });
        if (pressed.state === 'ended') return pressed;
        return await this.perform(ctx, card_id).finally(() => this.running.delete(card_id));
      });
      // Before "sending" is saved, the press itself failed. After that, `ended` has its own reader.
      ended.catch(reject);
    });
  }
  private async perform(ctx: RequestContext, card_id: string): Promise<Draft> {
    const { database, now } = this.runtime;
    const result = await this.result_of(ctx, card_id);
    const save = () =>
      database.write((tx) => {
        const draft = read_draft(tx, card_id);
        if (result.state === 'done') {
          draft.state = 'sent';
          draft.sent_at = now();
        } else if (result.code !== NO_ANSWER && is_other_person(tx, draft)) {
          // The account changed after the press, so Send again can never work.
          draft.state = 'ended';
          draft.reason = other_person(draft.service_name);
        } else {
          const known = result.code !== NO_ANSWER;
          draft.state = known ? 'failed' : 'unknown';
          draft.reason = known
            ? result.status === null
              ? result.message
              : `${draft.service_name} answered: ${result.message}`
            : 'No clear answer came back.';
        }
        write_draft(tx, draft);
        return draft;
      });
    return await save_again(save);
  }
  /** Never throws, because the draft must get its result. */
  private async result_of(ctx: RequestContext, card_id: string): Promise<ActionResult> {
    const { database, permissions, perform } = this.runtime;
    let permit: Permit | null = null;
    try {
      const { draft, requester_kind, requester_id } = database.read((sql) =>
        draft_row(sql, card_id),
      );
      const asker = { kind: requester_kind, id: requester_id } as RequestContext['principal'];
      const input = await this.files.hand_out(asker, draft);
      permit = permissions.permit_for_draft(ctx, draft, input, login_of(draft));
      return await perform(permit);
    } catch (error) {
      console.error('a draft was not sent as expected', card_id, String(error));
      // A used permit says that the login was in use, so it can have gone out.
      if (permit !== null && !permissions.is_unused(permit))
        return failed(NO_ANSWER, 'No clear answer came back.');
      return failed(
        'not_done',
        error instanceof PlannerError ? error.message : 'Regular Staff could not start this.',
      );
    }
  }

  /** A file of the draft, for the User and for the agent that made it. */
  file(ctx: RequestContext, card_id: string, index: number): { path: string; name: string } {
    const { draft, requester_kind, requester_id } = this.runtime.database.read((sql) =>
      draft_row(sql, card_id),
    );
    const { kind, id } = ctx.principal;
    if (kind !== 'owner' && (kind !== requester_kind || id !== requester_id))
      throw new PlannerError('agent_forbidden', 'Only the agent that asked can get this file.');
    const file = draft.files[index];
    if (!file) throw new PlannerError('not_found', 'This draft has no such file.');
    return { path: this.files.path(file), name: file.name };
  }

  /** The account went away, or another person possibly signed in. */
  end_for_account(tx: TransactionSql, account_id: string, reason: string): void {
    for (const draft of drafts_in(tx, ['waits', 'failed'], { account_id })) {
      if (draft.replaced_by !== null) continue;
      draft.state = 'ended';
      draft.reason = reason;
      write_draft(tx, draft);
    }
  }
  /** The User can have sent each older draft after the backup, also one that failed before. */
  after_restore(restored_at: number): void {
    this.runtime.database.write((tx) => {
      const older = { created_until: Math.ceil(restored_at) };
      for (const draft of drafts_in(tx, ['waits', 'failed', 'ended'], older)) {
        if (draft.replaced_by !== null) continue;
        draft.state = 'unknown';
        draft.reason = 'Regular Staff went back to a backup. This can have gone out after it.';
        write_draft(tx, draft);
      }
    });
  }
  /** An answer that could not be saved leaves its draft at "sending". */
  end_lost(): void {
    this.runtime.database.write((tx) => end_interrupted_drafts(tx, this.running));
  }
  /** Removes the files of drafts that cannot go out again. */
  async tidy(): Promise<void> {
    const { database } = this.runtime;
    await this.files.keep_only(() => {
      const waiting = database.read((sql) =>
        drafts_in(sql, ['waits', 'sending', 'failed', 'unknown', 'ended']),
      );
      return new Set(waiting.flatMap(({ files }) => files.map(({ copy }) => copy)));
    });
  }
}
