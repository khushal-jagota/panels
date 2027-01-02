export const DISCUSSION_RECAP = 'Waiting for the User to reply about';

/** The Worker reads intent in context. A note receipt alone never ends a discussion. */
export const DISCUSSION_RULE =
  'Read any note and later User messages first. If context is missing, check the recap and staff ticket history. After a restart, also read staff ticket history --previous. ' +
  'If the User asks to talk or says to hold the proposal, do not propose, even on a Worker owned stage. ' +
  `Discuss it with staff send-message --owner. Keep each recap within 80 characters. Start the waiting recap (staff recap) with "${DISCUSSION_RECAP}" and name the topic in a few words. ` +
  'End your turn and wait. Do not repeat a question that already waits. ' +
  'Only clear User agreement on the way forward or a request to propose ends the discussion. ' +
  'An answer to one question alone does not count. Neither does a restart or a reminder. Update the recap when work resumes. ' +
  'Outside a discussion, make ordinary edits and file without asking once the stage requirements are met. Ask about intent only if the words can really mean a request to talk.';
