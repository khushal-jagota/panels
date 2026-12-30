import {
  WORKER_ROLE_TEXT,
  manager_role_text,
  chief_role_text,
} from '../runtime/logic/conversation_start_resolution.ts';
import { SUBAGENT_ROLE_TEXT } from '../subagents/role_text.ts';
import { WORKER_STEP_SENDER_LABEL } from '../conversation/events.ts';
import { agent_commands, skill_text } from '../skills/agent_text.ts';

// A role can have a repository path or other supplied text after the program prefix.
const starts = [WORKER_ROLE_TEXT, manager_role_text(''), chief_role_text(''), SUBAGENT_ROLE_TEXT];

// A saved Worker start quotes the base, role and specialist skills before the workflow.
// A specialist under a different name keeps all its lines, including the saved guide.
export function role_text(text: string, staff: boolean): string {
  const start = starts.find((prefix) => text.startsWith(prefix));
  if (!start) return text;
  text = agent_commands(start, staff) + text.slice(start.length);
  const end = text.lastIndexOf('[/Ticket workflow guidance]');
  if (start !== WORKER_ROLE_TEXT || end < 0) return text;
  const parts = text.slice(0, end).split(/(?<=\n\n)(?=---\r?\n(?:name|description):)/m);
  const rendered = parts.map((part, index) => {
    if (!index) return part;
    const name = /^name:\s*["']?([\w-]+)/m.exec(part)?.[1];
    return name ? skill_text(name, part, staff) : part;
  });
  const tail = text.slice(end);
  if (!staff) return rendered.join('') + tail;
  return (
    rendered.join('') +
    tail.replace(
      /Ask with `panels send-message|do not run `panels ticket propose|run `panels ticket repository add/g,
      hints,
    )
  );
}

const hints = (part: string) => agent_commands(part, true);
function after(text: string, marker: string): string {
  const index = text.lastIndexOf(marker);
  return index < 0 ? text : text.slice(0, index) + hints(text.slice(index));
}

// A step can include a Brief, feedback and command output. Only its instruction and
// filing help are command templates. Other turns can carry a separate memory notice.
export function prompt_text(text: string, sender: string | null | undefined): string {
  if (sender === 'Regular Staff deployment recovery') return hints(text);
  if (sender === WORKER_STEP_SENDER_LABEL) {
    const step = text.replace(/(?:\. It is at Stage |Re-read your Ticket with )[^\n]*/, hints);
    if (step.startsWith('You are part-way through a step on ticket '))
      return after(step, '[/Ticket workflow guidance]');
    return step.endsWith('[/How to file this proposal]')
      ? after(step, '[How to file this proposal]')
      : step;
  }
  if (sender === 'Regular Staff') {
    if (
      text.startsWith('[From the memory]') ||
      text.startsWith('Check GBrain first.') ||
      text.startsWith('Use panels memory use get_skill')
    )
      return text.replace(
        /^(?:Use panels memory use get_skill|Save during chats\.|Check GBrain first\.|Regular Staff added this from the memory\.|\d+ more\. Use panels memory use list_pages).*$/gm,
        hints,
      );
    if (text.startsWith('Review the ')) return after(text, 'Read what you need before you decide:');
    return text.replace(
      /^(?:File a short, top-level recap with `panels recap`|Then send the User one short message with `panels send-message --owner`).*$/gm,
      hints,
    );
  }
  return text.replace(
    /^(Sent from the Proposal part of the Stage .*?Answer with: )panels structure answer /gm,
    '$1staff structure answer ',
  );
}
