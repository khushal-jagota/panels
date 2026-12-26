/** Plays the agent of the three jobs, and the people who answer its emails. */
import type { Database, TransactionSql } from '../../core/database/contracts.ts';
import type { Clock } from '../../core/clock.ts';
import { CHIEF, OWNER } from '../../core/contracts.ts';
import type { ConversationSystem } from '../../conversation/contracts.ts';
import { text_message_content } from '../../conversation/message_content.ts';
import { AgentMessageCompleted } from '../../conversation/backends/contracts.ts';
import type { ScriptedBackendRegistry } from '../../conversation/testing/scripted_registry.ts';
import { write_watch_notice } from '../../needs/data.ts';
import { apply } from '../../tickets/core/apply.ts';
import { read_ticket } from '../../tickets/data/index.ts';
import { latest_decision } from '../../tickets/data/decision_messages.ts';
import { unread_decisions } from '../../tickets/data/step_attempts.ts';
import type { ReviewStep, Told, TrialJob, TrialMail, TrialStep, WaitStep } from './trial_jobs.ts';

type News = 'answer' | 'silence';
interface Played {
  readonly job: TrialJob;
  readonly steps: Map<string, TrialStep>;
  readonly conversation_id: string;
  told: Told;
  /** The stage and the proposal before it. A Send back starts the same stage again. */
  round: string;
  part: 'comes' | 'works' | 'waits' | 'wakes' | 'reads' | 'filed';
  since: number;
  news: News | null;
  /** The proposal that the User decides on now. */
  last: ReviewStep | null;
}
const WORKS = 2000;
/** A Send back gives the next round a stage of its own, such as `needs_order_2`. */
const step_of = (stage: string) => stage.replace(/_\d+$/, '');
export const stage_of_step = (step: TrialStep) => ({
  id: step.id,
  label: step.label,
  instructions: step.recap,
  ...(step.kind === 'review' && { structure: step.structure }),
});

export class TrialPlayer {
  private readonly played = new Map<string, Played>();
  private busy = false;
  private readonly database: Database;
  private readonly clock: Clock;
  private readonly core: ConversationSystem;
  private readonly registry: ScriptedBackendRegistry;
  private readonly save: (tx: TransactionSql, ticket_id: string, mail: TrialMail) => string;
  constructor(o: {
    database: Database;
    clock: Clock;
    core: ConversationSystem;
    registry: ScriptedBackendRegistry;
    save: (tx: TransactionSql, ticket_id: string, mail: TrialMail) => string;
  }) {
    this.database = o.database;
    this.clock = o.clock;
    this.core = o.core;
    this.registry = o.registry;
    this.save = o.save;
  }

  add(ticket_id: string, job: TrialJob, conversation_id: string): void {
    this.played.set(ticket_id, {
      ...{ job, conversation_id, steps: new Map(job.steps.map((step) => [step.id, step])) },
      ...{ told: { version: 1, chosen: null }, round: '', part: 'filed', since: 0, news: null },
      last: null,
    });
  }
  /** The first proposal waits when the home opens. */
  file_first(tx: TransactionSql, ticket_id: string, now: number): string {
    const played = this.played.get(ticket_id)!;
    return this.file(tx, ticket_id, played, played.job.steps[0] as ReviewStep, now)!;
  }
  /** What stands on the page beside the app. */
  view() {
    const jobs = [...this.played].filter(([, { job }]) => job.steps.length > 1);
    return jobs.map(([ticket_id, { job, steps, part }]) => {
      const { stage } = this.database.read((sql) => read_ticket(sql, ticket_id));
      const step = steps.get(step_of(stage));
      const waits = step?.kind === 'wait' && part === 'waits';
      return {
        ...{ ticket_id, title: job.title, step: step?.label ?? 'Done' },
        can_pass: waits && step.seconds === null,
      };
    });
  }
  hear(ticket_id: string, news: News): void {
    const played = this.played.get(ticket_id);
    if (played?.part === 'waits') played.news = news;
  }
  /** A test home starts no agent by itself. `wake` brings each one its next step or its news. */
  start(wake: () => Promise<void>): () => Promise<void> {
    const timer = setInterval(() => void this.look(wake), 400);
    return async () => {
      clearInterval(timer);
      while (this.busy) await new Promise((resolve) => setTimeout(resolve, 20));
    };
  }
  private async look(wake: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await wake();
      for (const [ticket_id, played] of this.played) await this.play(ticket_id, played);
    } catch (error) {
      console.error('the trial agent failed', error);
    } finally {
      this.busy = false;
    }
  }

  private async play(ticket_id: string, played: Played): Promise<void> {
    const ticket = this.database.read((sql) => read_ticket(sql, ticket_id));
    if (ticket.pending_proposal) return;
    const running = await this.core.is_running(played.conversation_id);
    const step = played.steps.get(step_of(ticket.stage));
    const next = (part: Played['part']) => {
      played.part = part;
      played.since = Date.now();
    };
    const round = `${ticket.stage}:${ticket.proposal_id}`;
    if (played.round !== round) {
      played.round = round;
      this.learn(ticket_id, played);
      next('comes');
      if (!step) this.recap(ticket_id, played.job.ended(played.told));
    }
    if (!step) return;
    const passed = Date.now() - played.since;
    if (played.part === 'comes' && running) return next('works');
    if (played.part === 'works' && passed > WORKS) {
      if (step.kind === 'review') return await this.finish(ticket_id, played, step);
      this.recap(ticket_id, step.recap);
      await this.say(played, `${step.recap} A small script looks in the mailbox for me.`);
      return next('waits');
    }
    if (played.part === 'waits' && step.kind === 'wait') {
      if (step.seconds !== null && passed > step.seconds * 1000) played.news = 'answer';
      if (!played.news) return;
      const what = played.news === 'answer' ? step.answer(played.told) : step.silence!.result;
      this.database.write((tx) =>
        write_watch_notice(
          tx,
          `trial-${ticket_id}`,
          { kind: 'ticket', id: ticket_id },
          `Your script “${step.label}” found something.\n\n${what}`,
          this.clock.nowUnix(),
        ),
      );
      return next('wakes');
    }
    if (played.part === 'wakes' && running) return next('reads');
    if (played.part === 'reads' && passed > WORKS && step.kind === 'wait')
      await this.finish(ticket_id, played, step);
  }
  /** This agent knows only the names of its own choices in a note. */
  private learn(ticket_id: string, played: Played): void {
    const decision = this.database.read((sql) => latest_decision(sql, read_ticket(sql, ticket_id)));
    const again = decision?.decision === 'send_back';
    const choices = played.last?.choices;
    const named = choices?.find((name) => decision?.message?.includes(name));
    played.told = {
      version: again ? played.told.version + 1 : 1,
      chosen: choices ? (named ?? (again ? null : played.told.chosen)) : played.told.chosen,
    };
  }
  private async finish(ticket_id: string, played: Played, step: TrialStep): Promise<void> {
    this.database.write((tx) => {
      if (step.kind === 'review') this.file(tx, ticket_id, played, step);
      else this.end_wait(tx, ticket_id, played, step);
    });
    played.part = 'filed';
    await this.say(played, step.kind === 'review' ? 'It is ready for you.' : 'I wrote it down.');
  }
  private file(
    tx: TransactionSql,
    ticket_id: string,
    played: Played,
    step: ReviewStep,
    now = this.clock.nowUnix(),
  ): string | undefined {
    const { choices } = step;
    if (choices && !played.told.chosen)
      played.told = {
        ...played.told,
        chosen: choices[(played.told.version - 1) % choices.length]!,
      };
    const { told } = played;
    played.last = step;
    const card_id = step.mail && this.save(tx, ticket_id, step.mail(told));
    const text = step.text?.(told);
    this.propose(
      tx,
      ticket_id,
      card_id ? (text ? `${text}\n=== email\n${card_id}` : card_id) : text!,
      now,
    );
    this.recap_in(
      tx,
      ticket_id,
      told.version > 1 ? `New version ${told.version}, after your note.` : step.recap,
    );
    return card_id;
  }
  private end_wait(tx: TransactionSql, ticket_id: string, played: Played, step: WaitStep): void {
    const silence = played.news === 'silence' ? step.silence! : null;
    played.news = null;
    played.last = null;
    // A Worker cannot change its own steps. It asks its supervisor, and the supervisor adds them.
    if (silence) {
      for (const added of silence.then) played.steps.set(added.id, added);
      apply(tx, 'edit', ticket_id, {
        edit: {
          add_stages: silence.then.map((added) => ({
            ...{ before: 'done', ...stage_of_step(added) },
            reviewer: added.kind === 'review' ? OWNER : null,
          })),
        },
        ...{ title_max_chars: 200, principal: CHIEF, now: this.clock.nowUnix() },
      });
    }
    this.propose(tx, ticket_id, silence?.result ?? step.answer(played.told));
  }
  private propose(
    tx: TransactionSql,
    ticket_id: string,
    body: string,
    now = this.clock.nowUnix(),
  ): void {
    const note = unread_decisions(tx, read_ticket(tx, ticket_id)).at(-1);
    apply(tx, 'propose', ticket_id, {
      ...{ body, principal: { kind: 'ticket', id: ticket_id }, now },
      read_note: note?.proposal_id ?? null,
    });
  }
  private recap(ticket_id: string, recap: string): void {
    this.database.write((tx) => this.recap_in(tx, ticket_id, recap));
  }
  private recap_in(tx: TransactionSql, ticket_id: string, recap: string): void {
    apply(tx, 'edit', ticket_id, {
      ...{ edit: { recap }, title_max_chars: 200, principal: CHIEF, now: this.clock.nowUnix() },
    });
  }
  /** The last words of a turn. Then the agent rests. */
  private async say({ conversation_id }: Played, text: string): Promise<void> {
    const child = this.registry.child(conversation_id);
    const { token } = await child.inspect();
    if (token === null) return;
    await child.emit(new AgentMessageCompleted({ content: text_message_content(text) }), token);
    await child.finish();
  }
}
