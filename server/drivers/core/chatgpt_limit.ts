/** OpenAI's words and code in Codex and Pi, and OpenCode's own words for them. */
const LIMIT =
  /subscription[ _]sharing[ _]usage[ _]limit|^(?:Internal error: )?ChatGPT usage limit reached\b/i;
/** The apps know this sentence (`usageLimit` in the web app, `UsageLimit` on the iPhone), so its form is a contract. */
const REACHED =
  "ChatGPT's usage limit is reached. See Settings > Usage in ChatGPT for the reset time and the app limit.";

/** OpenAI does not say if the plan is used up or only the part that the person gives to this app. */
export function name_chatgpt_limit(said: string): string {
  return LIMIT.test(said) ? REACHED : said;
}
