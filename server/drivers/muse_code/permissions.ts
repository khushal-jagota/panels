import type { Connection, ViewEvent } from '@muse-code/sdk';
import { PermissionAnswerWriteFailed } from '../../conversation/backends/contracts.ts';
import { AnswerFate } from '../../conversation/contracts.ts';
import { Deferred } from '../../core/deferred.ts';
import { manual_permission } from '../core/manual_permission.ts';
import { control } from './protocol.ts';

type Frame<M extends string> = Extract<ViewEvent, { method: M }>['params'];
export type Request = Frame<'approval/requested'>;
type Update = Frame<'approval/updated'>;
type Choice = Request['availableChoices'][number];

function target({ subject, currentRequirementId }: Request | Update) {
  if (
    subject?.kind === 'fileAccess' &&
    (subject.access === 'write' || subject.access === 'read') &&
    typeof subject.path === 'string' &&
    subject.path.trim()
  )
    return `Access: ${subject.access}\nFile: ${subject.path}`;
  if (subject?.kind === 'shell' && typeof subject.command === 'string' && subject.command.trim()) {
    const stage = subject.stages?.find(
      (s) =>
        s.requirementId.approvalId === currentRequirementId.approvalId &&
        s.requirementId.sourceIndex === currentRequirementId.sourceIndex,
    );
    if (subject.stages?.length && !stage) return null;
    return (
      `Command: ${subject.command}` +
      (stage ? `\nStage ${stage.position} of ${stage.totalStages}` : '')
    );
  }
  return null;
}

type Pending = {
  id: string;
  requirement: Request['currentRequirementId'];
  detail: string | null;
  subagent: boolean;
  deny: Choice;
  allow?: Choice;
  sent?: {
    commandId: string;
    choice: Choice;
    terminal: Promise<boolean>;
    result: Deferred<boolean>;
  };
};

export class MusePermissions {
  private pending = new Map<string, Pending>();
  private closed = new Set<string>();
  private stopping = false;

  async request(frame: Request | Update, update: boolean) {
    const { approvalId, currentRequirementId: requirement, availableChoices: choices } = frame;
    if (this.stopping || this.closed.has(approvalId)) return;
    const previous = this.pending.get(approvalId);
    if (previous && requirement?.sourceIndex < previous.requirement.sourceIndex) return;
    if (update) {
      // Updates carry no turn ID. Only a request opened in this turn can be refreshed.
      if (!previous) return;
      if (!('change' in frame)) throw new Error('Invalid Muse update');
      const { change } = frame;
      if (change.kind === 'alreadyTerminal' || change.kind === 'resolving') {
        this.closed.add(approvalId);
        return;
      }
      const sent = previous.sent;
      if (
        sent &&
        change.kind === 'stageResolved' &&
        change.requirementId?.approvalId === approvalId &&
        change.requirementId.sourceIndex === previous.requirement.sourceIndex &&
        change.choiceId === sent.choice.choiceId &&
        change.decision === sent.choice.decision
      ) {
        // A terminal receipt can have a trailing stage update before the final decision.
        if (
          requirement?.sourceIndex === previous.requirement.sourceIndex ||
          (await sent.terminal) ||
          this.stopping
        )
          return;
        sent.result.resolve(true);
      }
    }
    if (
      typeof approvalId !== 'string' ||
      !approvalId.trim() ||
      requirement?.approvalId !== approvalId ||
      !Number.isSafeInteger(requirement.sourceIndex) ||
      requirement.sourceIndex < 0 ||
      !Array.isArray(choices)
    )
      throw new Error('Invalid Muse approval');
    const single = (decision: string) => {
      const matches = choices.filter(
        (c) =>
          c?.decision === decision &&
          c.scope === 'once' &&
          !c.rulePreview &&
          typeof c.choiceId === 'string' &&
          c.choiceId.trim() &&
          c.choiceId !== 'plan_bypass' &&
          typeof c.label === 'string' &&
          c.label.trim() &&
          !/bypass|always|persist|session|remember/i.test(c.label) &&
          choices.filter((other) => other?.choiceId === c.choiceId).length === 1,
      );
      return matches.length === 1 ? matches[0] : undefined;
    };
    const deny = single('denied');
    if (!deny) throw new Error('Muse did not offer a one-time refusal.');
    const allow = single('approved');
    const subagent = !!previous?.subagent || !!frame.subagentOrigin;
    const detail = allow && !subagent ? target(frame) : null;
    // The host can deliver one requirement by both notification and server request.
    if (
      !update &&
      previous &&
      previous.requirement.sourceIndex === requirement.sourceIndex &&
      previous.deny.choiceId === deny.choiceId &&
      previous.detail === detail &&
      previous.allow?.choiceId === (detail ? allow?.choiceId : undefined)
    )
      return;
    previous?.sent?.result.reject(new Error('Muse replaced the request.'));
    const event = manual_permission('Muse Code', detail);
    this.pending.set(approvalId, {
      id: event.ask.ask_id,
      detail,
      subagent,
      requirement,
      deny,
      allow: event.ask.detail ? allow : undefined,
    });
    return event;
  }

  resolved(frame: Frame<'approval/resolved'>) {
    this.closed.add(frame.approvalId);
    const sent = this.pending.get(frame.approvalId)?.sent;
    this.pending.delete(frame.approvalId);
    if (sent)
      sent.result.resolve(
        frame.decidedByCommandId === sent.commandId &&
          frame.decision === sent.choice.decision &&
          frame.policyResult === (frame.decision === 'approved' ? 'allow' : 'deny'),
      );
  }

  async answer(rpc: Connection, sessionId: string, id: string, option: string) {
    const ask = [...this.pending.values()].find((p) => p.id === id);
    const choice = option === 'allow' ? ask?.allow : option === 'deny' ? ask?.deny : undefined;
    if (!ask || !choice || ask.sent || this.closed.has(ask.requirement.approvalId))
      throw new PermissionAnswerWriteFailed(id);
    const commandId = rpc.mintCommandId();
    const result = new Deferred<boolean>();

    try {
      // A receipt only acknowledges intake. The view stream confirms the decision.
      const terminal = control(
        rpc.command(
          'approval/decide',
          {
            sessionId,
            approvalId: ask.requirement.approvalId,
            requirementId: ask.requirement,
            choiceId: choice.choiceId,
          },
          { commandId, maxAttempts: 1 },
        ),
      ).then((ack) => {
        if (
          ack.commandId !== commandId ||
          ack.status !== 'accepted' ||
          ack.approvalId !== ask.requirement.approvalId ||
          typeof ack.terminal !== 'boolean'
        )
          throw new Error('Invalid Muse permission receipt.');
        return ack.terminal;
      });
      ask.sent = { commandId, choice, result, terminal };
      const [, confirmed] = await control(Promise.all([terminal, result.promise]));
      if (!confirmed) throw new Error('Muse did not confirm the permission decision.');
      return AnswerFate.applied;
    } catch (cause) {
      throw new PermissionAnswerWriteFailed(id, { cause });
    }
  }

  stop() {
    this.stopping = true;
    for (const ask of this.pending.values()) ask.sent?.result.reject(new Error('Muse stopped.'));
    this.pending.clear();
  }
}
