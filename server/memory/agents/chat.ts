/**
 * GBrain speaks the usual OpenAI form. An agent takes and gives plain text, so a tool goes there
 * and back in the text form that GBrain uses for the agent that it starts by itself
 * (src/core/ai/providers/claude-cli-language-model.ts).
 */
interface ChatToolCall {
  readonly id: string;
  readonly type: 'function';
  readonly function: { readonly name: string; readonly arguments: string };
}
type ChatContent = string | readonly { readonly text?: string }[] | null | undefined;
export interface ChatRequest {
  readonly model: string;
  readonly messages: readonly {
    readonly role: string;
    readonly content?: ChatContent;
    readonly tool_calls?: readonly ChatToolCall[];
  }[];
  readonly tools?: readonly {
    readonly function: {
      readonly name: string;
      readonly description?: string;
      readonly parameters: unknown;
    };
  }[];
}
const plain = (content: ChatContent): string =>
  typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('');

function tool_rules(tools: NonNullable<ChatRequest['tools']>): string {
  const list = tools.map(({ function: tool }) => ({
    name: tool.name,
    description: tool.description ?? '',
    input_schema: tool.parameters,
  }));
  return `

## Tool Use Protocol

You have access to these tools:

\`\`\`json
${JSON.stringify(list, null, 2)}
\`\`\`

To call one or more tools in this turn, emit EXACTLY ONE block of this form, with no other text outside the block on its own lines:

<use_tools>
[
  {"name": "<tool name>", "input": <input object matching the tool's input_schema>}
]
</use_tools>

Multiple tool calls go in the array. Tool results are returned to you on the next turn as [tool_result <text>] entries. You may then call more tools or emit a final response.

When you are ready to give a final answer instead of calling tools, respond with prose text only — do not include a <use_tools> block in that case.
`;
}
export function question_text({ messages, tools }: ChatRequest): string {
  const instructions = messages
    .filter(({ role }) => role === 'system')
    .map(({ content }) => plain(content))
    .join('\n');
  const turns = messages
    .filter(({ role }) => role !== 'system')
    .map(({ role, content, tool_calls }) => {
      if (role === 'tool') return `User: [tool_result ${plain(content)}]`;
      if (role !== 'assistant') return `User: ${plain(content)}`;
      const calls = (tool_calls ?? []).map((call) => ({
        name: call.function.name,
        input: JSON.parse(call.function.arguments || '{}') as unknown,
      }));
      return `Assistant: ${plain(content)}${calls.length ? `\n<use_tools>${JSON.stringify(calls)}</use_tools>` : ''}`;
    });
  return `${instructions}${tools?.length ? tool_rules(tools) : ''}\n\n${turns.join('\n\n')}`;
}

/** Text that is not a correct call stays text, and GBrain then judges the answer. */
export function answer_message(text: string, id: string, has_tools: boolean) {
  const block = has_tools ? /<use_tools>\s*([\s\S]*?)\s*<\/use_tools>/.exec(text)?.[1] : undefined;
  const calls = block === undefined ? null : tool_calls(block, id);
  return calls === null
    ? { message: { role: 'assistant', content: text }, finish_reason: 'stop' }
    : {
        message: { role: 'assistant', content: null, tool_calls: calls },
        finish_reason: 'tool_calls',
      };
}
function tool_calls(block: string, id: string): readonly ChatToolCall[] | null {
  try {
    return (JSON.parse(block) as { name: string; input?: unknown }[]).map((call, index) => ({
      id: `${id}_${index}`,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
    }));
  } catch {
    return null;
  }
}
