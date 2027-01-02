/** The server's own sentence for a used-up allowance (`account_limit_message`). It names the tool,
 *  the account when the tool has several, and the reset time, so it is shown as it is. */
const USAGE_LIMIT =
  /^(?:the turn failed: )?(([\w .-]+?)( account "([^\n]+)")? is at its usage limit( for this model)?\.(?: It resets on \d{1,2} [A-Z][a-z]+ at \d{2}:\d{2} UTC\.)?)$/;
/** The server's sentence for the limit of a ChatGPT plan (`name_chatgpt_limit`). */
const CHATGPT_LIMIT =
  /^(?:the turn failed: )?(ChatGPT's usage limit is reached\. See Settings > Usage in ChatGPT for the reset time and the app limit\.)$/;
/** The sentence names the account only while the tool has several. */
export type UsageLimit = {
  account: string | null;
  sentence: string;
  tool: string;
  severalAccounts: boolean;
  thisModelOnly: boolean;
};
export function usageLimit(said: string | null): UsageLimit | null {
  const chatgpt = CHATGPT_LIMIT.exec(said?.trim() ?? '');
  if (chatgpt)
    return {
      account: null,
      sentence: chatgpt[1]!,
      tool: 'ChatGPT',
      severalAccounts: false,
      thisModelOnly: false,
    };
  const match = USAGE_LIMIT.exec(said?.trim() ?? '');
  return match
    ? {
        sentence: match[1]!,
        tool: match[2]!,
        severalAccounts: match[3] !== undefined,
        thisModelOnly: match[5] !== undefined,
        account: match[4] ?? null,
      }
    : null;
}
