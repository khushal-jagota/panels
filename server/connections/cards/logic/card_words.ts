import { outlook_changes } from '../../connector/outlook_calendar.ts';
import { FILE_ACCEPTED, IMESSAGE, personal_reply } from '../../../shared/message_replies.ts';
import { actionRequest, cardParts, visible } from '../../../shared/connection_answers.ts';
import type {
  ConnectionCardRowBody,
  ConnectionCardWords,
} from '../../../shared/conversationView.ts';
import { request_words } from './request_words.ts';

const tool_words = (tool: string): string[] =>
  tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\s_.-]+/)
    .filter(Boolean);
const is_added = (service: string): boolean => service.startsWith('mcp:');
/** `send_email` reads "Send email". A tool of an added address keeps the name that its service gave. */
export function tool_label(service: string, tool: string): string {
  if (is_added(service)) return tool;
  if (service === 'outlook_calendar') {
    const action = outlook_changes.find((a) => a.tool === tool);
    if (action) return action.description;
  }
  const label = tool_words(tool).join(' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The web and the iPhone app both show these words as they are. */
export function card_words(
  body: Pick<ConnectionCardRowBody, 'card' | 'state' | 'subagent'>,
): ConnectionCardWords {
  const { card } = body;
  const request =
    card.type === 'action'
      ? request_words(card.input, card.tool === null)
      : { about: null, recipients: null };
  const words = own_words(body);
  const asker = body.subagent && `Sub-agent “${visible(body.subagent.name)}”`;
  return {
    ...words,
    parts: words.parts ?? cardParts(card),
    title: visible(words.title),
    line: [asker, words.line && visible(words.line)].filter(Boolean).join(' ') || null,
    detail: words.detail && visible(words.detail),
    settled: words.settled && visible(words.settled),
    ...request,
  };
}
function own_words({
  card,
  state,
}: Pick<ConnectionCardRowBody, 'card' | 'state'>): Omit<
  ConnectionCardWords,
  'about' | 'recipients'
> {
  if (card.type === 'cloud_setup')
    return {
      title: 'Set up cloud computers',
      line: `“${card.ticket_title}” waits for this.`,
      detail: null,
      settled:
        state === 'pending'
          ? null
          : state === 'connected'
            ? 'Cloud computers are ready'
            : state === 'declined'
              ? 'You declined the setup'
              : 'The setup did not happen.',
    };
  if (card.type === 'command') {
    const what = card.runs === 'command' ? 'command' : 'script';
    return {
      title: `Run the ${what} “${card.name}”`,
      line: [
        card.place,
        'With full access.',
        card.counts_later && 'Also counts in later Tickets of this agent.',
      ]
        .filter(Boolean)
        .join(' '),
      detail: null,
      settled:
        state === 'pending'
          ? null
          : state === 'declined'
            ? `You said no. The ${what} does not run.`
            : state === 'allowed_by_program_mode' || state === 'allowed_by_dangerous_mode'
              ? [
                  state === 'allowed_by_program_mode'
                    ? 'Allowed, because the agent program does not ask.'
                    : 'Allowed while Dangerous mode is on.',
                  ...card.accounts.map(({ service_name }) => `${service_name} still asks.`),
                ].join(' ')
              : state === 'canceled'
                ? `Canceled. The ${what} did not run.`
                : `${what === 'command' ? 'Command' : 'Script'} allowed.`,
    };
  }
  if (card.type === 'subagent_ask')
    return {
      title: card.title,
      line: card.reason,
      detail: null,
      settled:
        state === 'pending'
          ? null
          : state === 'declined'
            ? 'You said no.'
            : state === 'allowed_once'
              ? 'Allowed once.'
              : state === 'allowed_by_dangerous_mode'
                ? 'Allowed while Dangerous mode is on.'
                : 'Canceled. The sub-agent does not wait for this now.',
    };
  const account = [card.service_name, card.account_name].filter(Boolean).join(', ');
  if (card.type === 'sign_in')
    return {
      title: `Connect ${card.service_name}`,
      line: [card.account_name, card.reason].filter(Boolean).join(' · '),
      detail: null,
      settled:
        state === 'pending'
          ? null
          : state === 'connected'
            ? `${card.service_name} connected`
            : state === 'declined'
              ? `Declined ${card.service_name}`
              : `The sign-in to ${card.service_name} did not happen.`,
    };
  if (card.type === 'permission_change') {
    return {
      title: 'The Boss changed a permission',
      line: account,
      detail: null,
      settled: state === 'undone' ? 'Undone' : null,
    };
  }
  if (card.type === 'script') {
    return {
      title: `Let the script “${card.script_name}” use ${card.service_name}`,
      line: account,
      detail: null,
      settled:
        state === 'pending'
          ? null
          : state === 'declined'
            ? `You said no. The script cannot use ${card.service_name}.`
            : state === 'allowed_by_dangerous_mode'
              ? 'Allowed once by Dangerous mode for connections.'
              : state === 'canceled'
                ? 'Canceled. The script did not run.'
                : 'Script allowed.',
    };
  }
  if (personal_reply(card)) {
    const message = JSON.parse(card.input);
    return {
      title: 'Send a message to ' + (message.name || message.to),
      line: [
        message.to,
        message.from && 'from ' + message.from,
        card.service === IMESSAGE && 'Goes out as ' + message.route + '.',
      ]
        .filter(Boolean)
        .join(', '),
      detail: card.failure,
      settled:
        state === 'pending'
          ? null
          : state === 'declined' || state === 'canceled'
            ? 'Canceled. Nothing was sent.'
            : {
                running: 'Sending…',
                done: message?.fileId ? FILE_ACCEPTED : 'Sent.',
                failed: 'Not sent. ' + (card.failure ?? 'Read the chat again.'),
                unknown: 'Send result unknown. Check the chat before sending again.',
              }[card.outcome ?? 'running'],
    };
  }
  const sends =
    card.tool !== null && tool_words(card.tool).some((word) => /^(send|reply)$/.test(word));
  const nothing = sends ? 'Nothing was sent.' : 'Nothing was done.';
  const allowed = {
    allowed_once: 'Allowed once.',
    always_allowed: 'Always allowed.',
    everything_allowed: `Everything in ${card.service_name} is allowed.`,
    allowed_by_dangerous_mode: 'Allowed once by Dangerous mode for connections.',
  };
  const outcome = {
    running: sends ? 'Sending…' : 'Working…',
    done: sends ? 'Sent.' : 'Done.',
    failed: `It failed. ${nothing}`,
    unknown: `${card.service_name} gave no clear answer. Check there if it happened.`,
  };
  return {
    ...actionRequest(card),
    line: account,
    detail: card.failure,
    settled:
      state === 'pending'
        ? null
        : state === 'declined'
          ? `You said no. ${nothing}`
          : state in allowed
            ? `${allowed[state as keyof typeof allowed]} ${card.done_by === 'agent' ? (card.used ? 'The agent used this.' : 'The agent can do it now.') : outcome[card.outcome ?? 'running']}`
            : `Canceled. ${nothing}`,
  };
}
