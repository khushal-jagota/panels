import approved from './agent_lines.json' with { type: 'json' };

// Only these complete lines in the named skill belong to the release. Never reconstruct
// an old line from words in an agent's copy. In particular, keep the line endings.
const lines = new Map(
  Object.entries(approved).map(([name, pairs]) => {
    const entries = Object.entries(pairs);
    return [
      name,
      {
        current: new Map(entries),
        previous: new Map(entries.map(([before, after]) => [after, before])),
      },
    ];
  }),
);

export function skill_text(name: string, text: string, staff: boolean): string {
  const versions = lines.get(name);
  if (!versions) return text;
  const replacements = staff ? versions.current : versions.previous;
  return text.replace(/[^\r\n]+/g, (line) => replacements.get(line) ?? line);
}

const COMMAND =
  /(?<![\w./-])(?:panels|staff)(?=` command| (?:--help|account|agent|api|credential|file|machine|manager|memory|page|recap|review|send-message|service|skill|structure|subagent|ticket|wait-for-checks|worker-type)\b)/g;
/**
 * The name that a machine knows. A text that an earlier release saved has the old name, and a
 * machine without our `staff` command still needs it. These are program instructions. Files, skill
 * bodies and quoted messages use separate paths.
 */
export const agent_commands = (text: string, staff: boolean): string =>
  text.replace(COMMAND, staff ? 'staff' : 'panels');
