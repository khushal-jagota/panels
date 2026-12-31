import { FILE_ACCEPTED, IMESSAGE, personal_reply } from '../../../shared/message_replies.ts';
import type { ConnectionPermission, ToolChoice } from '../../../shared/connections.ts';
import type {
  ConnectionCardRowBody,
  ConnectionCardWords,
} from '../../../shared/conversationView.ts';
import { request_words } from './request_words.ts';

const PERMISSION_WORDS: Record<ConnectionPermission, string> = {
  none: 'no permissions',
  changes: 'ask before changes',
  custom: 'custom',
};
const CHOICE_WORDS: Record<ToolChoice, string> = { allow: 'Allow', ask: 'Ask', off: 'Off' };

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
  const asker = body.subagent && `The sub-agent “${body.subagent.name}” asks.`;
  return {
    ...words,
    ...(asker && { line: [asker, words.line].filter(Boolean).join(' ') }),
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
      title: 'Needs a setup',
      line: 'Cloud computers',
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
    const keys = card.secret_names.join(', ');
    const uses = card.accounts.map(
      ({ service_name, account_name }) =>
        `It uses ${service_name}${account_name ? ` with ${account_name}` : ''}.`,
    );
    const parts = uses.length ? `${what} or an account` : what;
    return {
      title: `Let Regular Staff run the ${what} “${card.name}”`,
      line: [
        card.place,
        `If the ${parts} changes, it asks again.`,
        card.counts_later && 'A yes also counts in later Tickets of this agent.',
      ]
        .filter(Boolean)
        .join(' '),
      detail: ['It runs with full access.', keys && `Its saved keys: ${keys}.`, ...uses]
        .filter(Boolean)
        .join(' '),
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
      detail: card.detail,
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
  const who = card.account_name ?? card.service_name;
  if (card.type === 'sign_in')
    return {
      title: 'Needs a sign-in',
      line: card.account_name ? `${card.service_name}, ${card.account_name}` : card.service_name,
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
    const [first] = card.tools;
    const now =
      card.before !== card.after || !first
        ? PERMISSION_WORDS[card.after]
        : card.tools.length === 1
          ? `${tool_label(card.service, first.tool)} is on ${CHOICE_WORDS[first.after]}`
          : `${card.tools.length} tools`;
    return {
      title: 'Changed permissions',
      line: `${who}: ${now}`,
      detail: [
        `Before: ${PERMISSION_WORDS[card.before]}.`,
        ...card.tools.map(
          ({ tool, after }) => `${tool_label(card.service, tool)}: ${CHOICE_WORDS[after]}`,
        ),
      ].join('\n'),
      settled: state === 'undone' ? 'Undone' : null,
    };
  }
  const account = card.account_name && `With ${card.account_name}.`;
  if (card.type === 'script') {
    // The name of a script reads like the other names on a card.
    const { about } = request_words(JSON.stringify({ name: card.script_name }), false);
    return {
      title: `Let the script ${about ?? 'without a name'} use ${card.service_name}`,
      line: [account, 'If the script changes, it asks again.'].filter(Boolean).join(' '),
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
    const message = card.service === IMESSAGE ? JSON.parse(card.input) : null;
    return {
      title: 'Send this message in ' + card.service_name + '?',
      line: message ? 'Goes out as ' + message.route + '.' : 'Check the recipient and the message.',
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
  const note =
    card.tool === null
      ? 'This request is not one of the listed tools.'
      : card.effect === 'unknown'
        ? `${card.service_name} does not say if this changes anything.`
        : null;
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
    title:
      card.tool === null
        ? `Send a request to ${card.service_name}`
        : is_added(card.service)
          ? `Use ${card.tool} in ${card.service_name}`
          : `${tool_label(card.service, card.tool)} in ${card.service_name}`,
    line: [account, note].filter(Boolean).join(' ') || null,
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
