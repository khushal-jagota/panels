import type { SlackLink, SlackMessage } from '../contracts.ts';

/** A program that posts with a login of the User has `app_id` or `bot_id`, also with the right writer. */
function by_a_program(message: SlackMessage): boolean {
  return Boolean(message.app_id || message.bot_id);
}
/** An edit does not count, because a program with a login of the User can change a typed text. */
export function is_typed(message: SlackMessage): boolean {
  return (
    Boolean(message.client_msg_id && message.text?.trim()) &&
    !by_a_program(message) &&
    message.subtype !== 'me_message' &&
    !message.edited &&
    !message.files?.length &&
    !message.attachments?.some(({ is_share }) => is_share)
  );
}
/** Null is for a message that gets no answer: of another person or a program, an edit, a deletion. */
export function judge(message: SlackMessage, link: SlackLink): 'typed' | 'not_typed' | null {
  if (message.user !== link.member || by_a_program(message)) return null;
  if (
    message.subtype &&
    !['file_share', 'thread_broadcast', 'me_message'].includes(message.subtype)
  )
    return null;
  return is_typed(message) ? 'typed' : 'not_typed';
}

/** Slack puts links and names between angle brackets, and escapes the brackets that a person types. */
export function typed_text(text: string): string {
  return text
    .replace(/<([^<>|]*)(?:\|([^<>]*))?>/g, (_, target: string, label?: string) => {
      if (/^[@#]/.test(target)) return label ? target[0] + label.replace(/^[@#]/, '') : target;
      if (target.startsWith('!')) return label ?? '@' + target.slice(1);
      const address = target.replace(/^mailto:/, '');
      return !label || label === address || address === `http://${label}`
        ? address
        : `[${label}](${address})`;
    })
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}
