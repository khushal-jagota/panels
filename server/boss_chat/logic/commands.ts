/** What the User can do with The Boss beside writing. The menu and each place read this list. */

/** `says` stands in the list of a place, and `button` in the menu. */
export const COMMANDS = {
  menu: { says: 'Show what The Boss does now, and all that you can do', button: null },
  stop: { says: 'Stop the present work', button: 'Stop' },
  new: { says: 'Start a new conversation', button: 'New conversation' },
  model: { says: 'Choose the program, account and model', button: 'Model and account' },
  waiting: { says: 'Show your messages that wait', button: 'Waiting messages' },
  queue: { says: 'Send the words after it when the present work ends', button: null },
  now: { says: 'Stop the present work and send the words after it', button: null },
  history: { says: 'Read earlier conversations', button: 'Earlier conversations' },
  usage: { says: 'Show how much of each account is left', button: 'Usage' },
  update: { says: 'Ask for a new recap', button: 'Ask for an update' },
  dangerous: { says: 'Turn Dangerous mode on or off', button: 'Dangerous mode' },
  machine: { says: 'Move The Boss to another machine', button: 'Move to a machine' },
  look: { says: 'Change the picture of The Boss', button: 'Picture' },
  commands: { says: 'List the commands of the program', button: 'Commands' },
} as const;
export type CommandName = keyof typeof COMMANDS;
/** These two send words, and the others need none. */
export type SendingCommand = 'queue' | 'now';
export const is_command = (name: string): name is CommandName => Object.hasOwn(COMMANDS, name);
