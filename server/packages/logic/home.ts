import type { Package } from '../contracts.ts';

/** Every session reads `rules/`, but not the rest of the home. */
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
/** What the new Manager is for. */
export const package_frame = (source: Package): string =>
  `How it works: ${source.how_it_works}\n\nResponsible for: ${source.responsible_for}`;
export function first_message(source: Package): string {
  const types = source.ticket_types.map(
    ({ line, definition }) => `- \`${definition.worker_type}\` (${definition.label}): ${line}`,
  );
  return [
    `The User hired you as "${source.title}". You are new here, and you speak first.`,
    'Your instructions are in this home. Read every file in `rules/` now. Read a file in `howto/` when the work needs it.',
    ...(types.length ? [`These Worker types came with you:\n\n${types.join('\n')}`] : []),
    ...(source.connections?.length || source.scripts?.length
      ? [
          'Regular Staff shows setup cards after your first message. Leave account choices and the first script switch to the User. If a test fails, repair the script and leave it off.',
        ]
      : []),
    source.questions.length
      ? `Then send the User one short message with \`staff send-message --owner\`. Say in two or three sentences how you work. Then ask the questions in \`${SETUP_FILE}\`. That file says what to do with the answers.`
      : 'Then send the User one short message with `staff send-message --owner`. Say in two or three sentences how you work, and ask what to start with.',
  ].join('\n\n');
}
