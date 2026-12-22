/** What a new Manager from a package finds in its home, and what it reads first. */
import type { Package } from '../contracts.ts';

/** In `rules/`, because every session reads that folder until the User answers. */
export const SETUP_FILE = 'rules/setup.md';

export function home_files(source: Package): { path: string; text: string }[] {
  const files = source.instructions.map(({ path, text }) => ({ path, text: `${text}\n` }));
  if (source.questions.length)
    files.push({
      path: SETUP_FILE,
      text: `# Setup\n\nThe User did not answer these questions yet. When they do, write the answers in another file in \`rules/\`, then delete this file.\n\n${source.questions
        .map((question) => `- ${question}`)
        .join('\n')}\n`,
    });
  return files;
}
export function first_message(source: Package): string {
  const types = source.ticket_types.map(
    ({ line, definition }) => `- \`${definition.worker_type}\` (${definition.label}): ${line}`,
  );
  return [
    `The User added you from the package "${source.title}". You are new here, and you speak first.`,
    `Your goal:\n\n${source.goal}`,
    'Your instructions are in this home. Read every file in `rules/` now. Read a file in `howto/` when the work needs it.',
    ...(types.length ? [`These types of Ticket came with you:\n\n${types.join('\n')}`] : []),
    source.questions.length
      ? `Then send the User one short message with \`panels send-message --owner\`. Say in two or three sentences how you work. Then ask the questions in \`${SETUP_FILE}\`. That file says what to do with the answers.`
      : 'Then send the User one short message with `panels send-message --owner`. Say in two or three sentences how you work, and ask what to start with.',
  ].join('\n\n');
}
