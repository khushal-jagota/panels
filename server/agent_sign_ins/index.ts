/** The sign-ins that the home keeps for agents on machines that have none of their own. */
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { default_instance_id_for_driver } from '../drivers/core/identity.ts';
import type { HomeSignInKind } from '../drivers/core/manifest.ts';
import type { PrivateTexts } from '../connections/private_texts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { OPENAI } from './chatgpt/configuration.ts';
import type { OpenAiAddresses } from './chatgpt/configuration.ts';
import { ChatGptSignIn } from './chatgpt/index.ts';
import { SIGN_IN_NEEDED_CODE } from './contracts.ts';
import type {
  AgentSignInMaterial,
  HomeSignIn,
  HomeSignInView,
  ListedSignIn,
  OfferedAgent,
} from './contracts.ts';
import * as data from './data.ts';

export type {
  AgentSignInMaterial,
  HomeSignInView,
  ListedSignIn,
  OfferedAgent,
} from './contracts.ts';

/** An unused sign-in ends after 30 days, so the home renews it although no machine asks. */
const KEEP_INTERVAL_MS = 24 * 60 * 60_000;

const KINDS = new Map<string, HomeSignInKind>(
  BUILT_IN_MANIFESTS.flatMap(({ driver_kind, manifest }) =>
    typeof manifest.home_sign_in !== 'string'
      ? []
      : [[default_instance_id_for_driver(driver_kind), manifest.home_sign_in] as const],
  ),
);
/** True for a machine whose agents use the sign-ins of the home. */
export const uses_home_sign_ins = (sql: ReadSql, machine_id: string): boolean =>
  data.is_marked(sql, machine_id);

export class AgentSignIns {
  private readonly database: Database;
  private readonly sign_ins: Record<HomeSignInKind, HomeSignIn>;
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(
    database: Database,
    private_texts: PrivateTexts,
    options: { now_ms?: () => number; openai?: OpenAiAddresses } = {},
  ) {
    this.database = database;
    this.sign_ins = {
      chatgpt: new ChatGptSignIn(
        private_texts,
        options.now_ms ?? Date.now,
        options.openai ?? OPENAI,
      ),
    };
  }
  /** From now on the agents of this machine use the sign-ins of the home. */
  use_on(tx: TransactionSql, machine_id: string): void {
    data.mark(tx, machine_id);
  }
  /** What one agent needs to work on that machine, and how long it is good. */
  async material(backend_key: string, machine_id: string): Promise<AgentSignInMaterial> {
    if (!this.database.read((sql) => data.is_marked(sql, machine_id)))
      throw new PlannerError('agent_forbidden', 'This machine uses its own sign-ins.');
    return this.of(backend_key).material();
  }
  /** From saved facts only, so it also works inside a write. */
  is_signed_in(sql: ReadSql, backend_key: string): boolean {
    const kind = KINDS.get(backend_key);
    return kind !== undefined && this.sign_ins[kind].view(sql).state === 'signed_in';
  }
  /** The agents that have a sign-in at the home, with their models. */
  async offers(): Promise<readonly OfferedAgent[]> {
    const agents = [...KINDS].filter(
      ([, kind]) => this.sign_ins[kind].view().state === 'signed_in',
    );
    return Promise.all(
      agents.map(async ([backend_key, kind]) => ({
        backend_key,
        models: await this.sign_ins[kind].models(),
      })),
    );
  }
  /** What a screen shows. It holds no secret. */
  list(): readonly ListedSignIn[] {
    return [...KINDS].map(([backend_key, kind]) => ({
      backend_key,
      ...this.sign_ins[kind].view(),
      task_count: this.task_count(backend_key),
    }));
  }
  start(backend_key: string, options: { another_account: boolean }): string {
    return this.of(backend_key).start(options);
  }
  finish(backend_key: string, return_address: string): Promise<HomeSignInView> {
    return this.of(backend_key).finish(return_address);
  }
  async sign_out(backend_key: string): Promise<void> {
    const sign_in = this.of(backend_key);
    const task_count = this.task_count(backend_key);
    if (task_count > 0)
      throw new PlannerError(
        'validation',
        task_count === 1
          ? '1 task runs on a cloud computer with this sign-in.'
          : `${task_count} tasks run on cloud computers with this sign-in.`,
        { task_count },
      );
    await sign_in.sign_out();
  }
  start_keeping(): void {
    const keep = (): void => {
      for (const sign_in of Object.values(this.sign_ins))
        if (sign_in.view().state === 'signed_in')
          void sign_in.material().catch((error: unknown) => {
            if (!(error instanceof PlannerError) || error.code !== SIGN_IN_NEEDED_CODE)
              console.warn('a sign-in of the home was not renewed');
          });
    };
    this.timer = setInterval(keep, KEEP_INTERVAL_MS);
    this.timer.unref();
    keep();
  }
  close(): void {
    clearInterval(this.timer);
    for (const sign_in of Object.values(this.sign_ins)) sign_in.close();
  }
  private task_count(backend_key: string): number {
    return this.database.read((sql) => data.task_count(sql, backend_key));
  }
  private of(backend_key: string): HomeSignIn {
    const kind = KINDS.get(backend_key);
    if (kind === undefined)
      throw new PlannerError('not_found', 'The home cannot keep a sign-in for this agent.');
    return this.sign_ins[kind];
  }
}
