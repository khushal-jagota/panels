/** Keep a single question in plain text, including names and addresses. */
export const plain_text_environment = { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' } as const;

export const plain_text = (text: string) => text.replaceAll('@', '@\u2060');
export const answer_text = (text: string) => text.replaceAll('@\u2060', '@');
