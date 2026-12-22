import { copyToClipboard } from "../clipboard";
import { linkLabels } from "../markdownLinks";
import { USER_REVIEW, USER_ANSWER, USER_PERMISSION, TURN_FAILED } from "../../../../server/tickets/logic/status_presentation";
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { TranscriptRow } from './transcript';
import { messageContentText } from './wire';
import type { ConversationViewStatus } from './view/contracts';
import { shown_question, type ConversationActivity } from '../../../../server/conversation/activity.ts';

/** Only the newest addressed reply supplies the preview, including attachment-only replies. */
export function latestUnreadReply(rows: readonly TranscriptRow[], readThrough: number): string | null {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row.kind === 'agent_message' && row.toOwner) {
      return row.sequence > readThrough ? messageContentText(row.content) : null;
    }
  }
  return null;
}

const parser = unified().use(remarkParse).use(remarkGfm);
/** Plain text keeps block boundaries without turning a closed dock into another renderer. */
export function dockPreviewText(source: string | null | undefined): string | null {
  if (!source?.trim()) return null;
  const tree = parser.parse(source);
  function text(node: { type: string; value?: string; alt?: string | null; children?: unknown[] }): string {
    if (node.type === 'html' || node.type === 'definition' || node.type === 'thematicBreak') return '';
    if (node.type === 'image') return node.alt ?? '';
    if (node.type === 'break') return '\n';
    if (node.value !== undefined) return node.value;
    const separator = ['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow'].includes(node.type) ? '\n' : '';
    return (node.children ?? []).map(child => text(child as Parameters<typeof text>[0])).join(separator);
  }
  return text(tree).replace(/\n[ \t]*\n+/g, '\n').trim() || null;
}

type PaneRole = 'Worker' | 'Manager' | 'Chief';
const ROLE_TITLES: Record<PaneRole, string> = { Worker: 'Worker', Manager: 'Manager', Chief: 'The Boss' };
/** Who the opened conversation is with, for its top bar: the owner's own name for it when the
 * page gave one, else the role the pane already knows. Never blank, never invented. */
export function paneTitleFor(title: string | null | undefined, role: PaneRole): string {
  return linkLabels(title?.trim() || ROLE_TITLES[role]);
}

/** What went wrong last, if the last thing that happened went wrong: the newest turn ended
 * failed, or the newest message was refused delivery. Read from the same facts the dock's
 * line and the transcript's error rows are drawn from, so the bar never says more than they
 * do. A message sent after a failure is the person moving on, and the failure goes with it. */
export type PaneFailure = 'turn_failed' | 'not_delivered';
export function paneFailureFrom(facts: {
  /** The newest turn boundary (a turn ending or a message starting one) is a failed ending. */
  lastBoundaryFailed: boolean;
  /** The kind of the newest thing that happened, as the dock reads it. */
  latestKind: string | null;
}): PaneFailure | null {
  if (facts.latestKind === 'prompt_refused') return 'not_delivered';
  if (facts.lastBoundaryFailed) return 'turn_failed';
  return null;
}

/** Whether the newest thing that happened is the turn being stopped: a turn that ended
 * interrupted, or one the record says stopped. It holds until the next turn starts. */
export function interruptedFrom(latest: { kind: string; ending?: string } | null | undefined): boolean {
  if (!latest) return false;
  return latest.kind === 'turn_stopped' || (latest.kind === 'turn_ended' && latest.ending === 'interrupted');
}

/** The one state the conversation is in, which the opened pane's header, the dock's status
 * line and the turn's meta line all read, so they can never disagree. Its words never name a
 * tool or a command: Focus does not speak of the work, and these are read in both lenses. */
export type ConversationStateKind =
  | 'idle' | 'working' | 'waiting' | 'failed' | 'undelivered' | 'interrupted' | 'setting-up' | 'running-command'
  | 'offline' | 'read-only';
export type ConversationStateReading = {
  state: ConversationStateKind;
  /** The words the header and the dock say. Empty for idle. */
  text: string;
  /** Which mark is drawn: spinner, accent dot, alert, stop square, or nothing. */
  mark: 'spinner' | 'dot' | 'alert' | 'stop' | null;
};
export type ConversationStateFacts = {
  readOnly: boolean;
  activityUncertain: boolean;
  /** What the agent is doing now, as the server says it. Null while no one can say. */
  activity: ConversationActivity | null;
  /** What the running turn asks the person for, in the ask's own words ("Needs User permission"). One wording per state: the ask card, the dock's line and the sidebar. */
  waitingFor?: AskWaitingFor;
  /** A decision on the page waits on the person, apart from the conversation. */
  waitingOnPage?: 'approval' | null;
  /** The Ticket's Worker is being prepared: a Ticket fact, often before any conversation. */
  workerSetup: boolean;
  firstCopy?: boolean;
  /** The Ticket's stage runs its command, and the Worker has no part in it. */
  runningCommand?: boolean;
  /** How long the running turn has taken, formatted, or null while that is not known. */
  elapsed: string | null;
  /** What went wrong last, or null. */
  failure?: PaneFailure | null;
  /** The newest thing that happened is the turn being stopped. */
  interrupted?: boolean;
};

export const FIRST_COPY = 'Getting the code for the first time';

/** Precedence: waiting > failed / not delivered > working > running command > setting up > interrupted > idle.
 * A machine Panels cannot read, and a past conversation, say only that: "Machine offline",
 * the dock's words, with a still dot and no clock, also while its setup is recorded. */
export function conversationState(facts: ConversationStateFacts): ConversationStateReading {
  if (facts.readOnly) return { state: 'read-only', text: 'Past conversation · read only', mark: null };
  if (facts.activityUncertain) return { state: 'offline', text: 'Machine offline', mark: 'dot' };
  if (facts.activity === 'waiting_for_you') return { state: 'waiting', text: waitingWords(facts.waitingFor ?? null), mark: 'dot' };
  if (facts.waitingOnPage) return { state: 'waiting', text: USER_REVIEW, mark: 'dot' };
  if (facts.failure === 'turn_failed') return { state: 'failed', text: TURN_FAILED, mark: 'alert' };
  if (facts.failure === 'not_delivered') return { state: 'undelivered', text: 'Message not delivered', mark: 'alert' };
  if (facts.activity === 'working' || facts.activity === 'background') return { state: 'working', text: facts.elapsed ? `Working for ${facts.elapsed}` : 'Working', mark: 'spinner' };
  if (facts.runningCommand) return { state: 'running-command', text: 'Running command', mark: 'spinner' };
  if (facts.activity === 'starting' || facts.workerSetup) return { state: 'setting-up', text: facts.firstCopy ? FIRST_COPY : 'Setting up', mark: 'spinner' };
  if (facts.interrupted) return { state: 'interrupted', text: 'Stopped', mark: 'stop' };
  return { state: 'idle', text: '', mark: null };
}

/** Which ask the running turn waits on, as the conversation's status names it. */
export type AskWaitingFor = 'approval' | 'answer' | null;
export function askWaitingFor(status: Pick<ConversationViewStatus, 'pending_permission' | 'pending_user_input'> | null | undefined): AskWaitingFor {
  if (!status) return null;
  // The view gives the newest of each kind. Restore the publication's event order.
  const open = [status.pending_permission, status.pending_user_input]
    .filter(question => question !== null)
    .sort((a, b) => a.source_sequence - b.source_sequence);
  const question = shown_question(open);
  return question === null ? null : question.kind === 'permission' ? 'approval' : 'answer';
}

/** The words for a conversation waiting on the person, the same words its ask card leads with. */
export function waitingWords(kind: AskWaitingFor): string {
  return kind === 'approval' ? USER_PERMISSION
    : kind === 'answer' ? USER_ANSWER
    : 'Needs User input';
}

const HEAD_STATES: ReadonlySet<ConversationStateKind> = new Set(['working', 'running-command', 'setting-up', 'offline', 'read-only']);
export type PaneHeadStatus = ConversationStateReading;
export function paneHeadStatus(facts: ConversationStateFacts): PaneHeadStatus | null {
  // The open thread draws the failure at the message or turn. Its clock still runs.
  const reading = conversationState({ ...facts, waitingOnPage: null, failure: facts.activity === 'background' ? null : facts.failure });
  return HEAD_STATES.has(reading.state) ? reading : null;
}

/** The dock's status line says one of six things: the agent working, waiting on the person's
 * answer or approval, being set up, idle, the Ticket's command running, or a machine Panels cannot read, which it says with
 * no motion and no clock. A failed send or turn can coexist with live background work. */
export type DockStatus =
  | { kind: 'working'; clock: string | null; failure?: string }
  | { kind: 'waiting'; waitingFor: AskWaitingFor; clock: null }
  | { kind: 'first-copy'; clock: string | null }
  | { kind: 'running-command' | 'setting-up' | 'idle' | 'offline'; clock: null };
export function dockStatusFrom(facts: {
  conversation: ConversationStateFacts;
  offline: boolean;
  turnClock: string | null;
  setupClock?: string | null;
}): DockStatus {
  if (facts.offline) return { kind: 'offline', clock: null };
  // The turn or message shows its failure. It must not hide a live clock or setup.
  const activity = { ...facts.conversation, waitingOnPage: null };
  const { state, text } = conversationState({ ...activity, failure: null });
  if (state === 'working' && activity.failure)
    return { kind: 'working', clock: facts.turnClock, failure: conversationState(activity).text };
  if (state === 'waiting') return { kind: 'waiting', waitingFor: facts.conversation.waitingFor ?? null, clock: null };
  if (text === FIRST_COPY) return { kind: 'first-copy', clock: facts.setupClock ?? null };
  if (state === 'setting-up' || state === 'running-command') return { kind: state, clock: null };
  if (state === 'working') return { kind: 'working', clock: facts.turnClock };
  return { kind: 'idle', clock: null };
}

/** Copies a fact (the workspace path) for the person. Says whether it landed, so the control
 * only says "Copied" when it did. */
export function copyText(
  text: string,
  clipboard: Pick<Clipboard, 'writeText'> | undefined = globalThis.navigator?.clipboard
): Promise<boolean> {
  return copyToClipboard(text, clipboard);
}
