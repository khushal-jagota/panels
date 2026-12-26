/** GitHub for the agents of one machine: through the home, or with its copy while the home is away. */
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { RequestContext } from '../../core/contracts.ts';
import type { MachineDoor, Passage, WaitingAgent } from '../../connections/replica/door.ts';
import { HomeIsAway } from '../../connections/replica/door.ts';
import { mark_not_taken } from '../../executor/machine/transport/errors.ts';
import { GitHubAccess } from '../access.ts';
import { choice_facts } from '../account_choice.ts';
import type { ProjectFacts } from '../account_choice.ts';
import { GitHubLine } from '../line.ts';
import type { RelayAnswer, RelayRequest } from './contracts.ts';
import { KeptBody } from './kept_body.ts';

/** Who sent a request, as this machine knows it. A command run has no chat, so nobody wakes it. */
export interface MachineCaller {
  readonly ctx: RequestContext;
  readonly ticket_id: string | null;
  readonly waits: WaitingAgent | null;
}
export type Reply = (answer: RelayAnswer, body: Readable) => Promise<void>;
export interface GitHubAtMachineOptions {
  readonly door: Pick<MachineDoor, 'pass' | 'copied' | 'for_program'>;
  /** Null: Regular Staff itself, for a checkout. */
  caller(request: RelayRequest): MachineCaller | null;
  at_home(
    request: RelayRequest,
    body: Readable | null,
    reply: Reply,
    signal: AbortSignal,
  ): Promise<void>;
  readonly line?: Pick<GitHubLine, 'client' | 'relay' | 'close'>;
}
const NOTHING: ProjectFacts = { repositories: [], tickets: {} };

export class GitHubAtMachine {
  private readonly options: GitHubAtMachineOptions;
  private readonly line: Pick<GitHubLine, 'client' | 'relay' | 'close'>;
  private stopping: Promise<void> | null = null;
  constructor(options: GitHubAtMachineOptions) {
    this.options = options;
    this.line = options.line ?? new GitHubLine();
  }
  async send(
    request: RelayRequest,
    source: Readable | null,
    reply: Reply,
    gone: AbortSignal,
  ): Promise<void> {
    const body = source && new KeptBody(source);
    let answer_of_home: Readable | null = null;
    const passage: Passage<void> = {
      at_home: (signal) =>
        this.options.at_home(
          request,
          body && body.again(),
          async (answer, incoming) => {
            answer_of_home = incoming;
            await reply(answer, incoming);
          },
          AbortSignal.any([signal, gone]),
        ),
      moved: () =>
        (body?.bytes ?? 0) +
        ((answer_of_home as Partial<IncomingMessage> | null)?.socket?.bytesRead ?? 0),
      can_start_again: () => answer_of_home === null && !gone.aborted && (body?.whole ?? true),
      only_reads:
        ['GET', 'HEAD'].includes(request.method) ||
        request.path.split('?')[0]!.endsWith('/git-upload-pack'),
      alone: () => this.alone(request, body && body.again(), reply, gone),
    };
    try {
      await this.options.door.pass(passage);
    } catch (error) {
      throw error instanceof HomeIsAway ? mark_not_taken(error) : error;
    }
  }
  private async alone(
    request: RelayRequest,
    body: Readable | null,
    reply: Reply,
    signal: AbortSignal,
  ): Promise<void> {
    const { door } = this.options;
    const caller = this.options.caller(request);
    const access = new GitHubAccess({
      ...{ client: this.line.client, relay: this.line.relay },
      connections: door.for_program(
        caller && { conversation_id: caller.ctx.conversationId, waits: caller.waits },
      ),
      facts: choice_facts({
        accounts: () => door.copied('github').accounts,
        projects: () => (door.copied('github').facts as ProjectFacts | null) ?? NOTHING,
        // The home keeps it at the next request that goes through it.
        keep: () => {},
      }),
      needs_sign_in: () => {},
    });
    await access.serve(
      { ctx: caller?.ctx ?? null, ticket_id: caller?.ticket_id ?? null },
      request,
      body ?? Readable.from([]),
      { signal, reply },
    );
  }
  stop(): Promise<void> {
    return (this.stopping ??= this.line.close());
  }
  async settled(): Promise<void> {
    await this.stopping;
  }
}
