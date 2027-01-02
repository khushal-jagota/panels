import type { Speak } from '../contracts.ts';
import type { Input } from './graph.ts';

/** An invented Outlook for Saving. Scripts can answer a write and then lose its reply. */
export class InventedOutlook implements Speak {
  own_address = 'lee@harbour.example';
  calls: { tool: string; input: Input }[] = [];
  replies: Record<string, unknown[]> = {};
  reply(tool: string, ...answers: unknown[]) {
    (this.replies[tool] ??= []).push(...answers);
    return this;
  }
  async request({ tool, input }: Parameters<Speak['request']>[0]): ReturnType<Speak['request']> {
    if (!tool) throw Error('Outlook needs a named tool.');
    this.calls.push({ tool, input });
    const list = this.replies[tool];
    if (!list?.length) throw Error('No invented reply for ' + tool);
    const result = list.shift();
    if (result instanceof LostReply)
      return {
        state: 'failed',
        status: result.status,
        headers: {},
        code: 'fault',
        message: result.message,
      };
    return { state: 'done', result };
  }
}
export class LostReply extends Error {
  status: number | null;
  constructor(status: number | null, message = 'Lost answer') {
    super(message);
    this.status = status;
  }
}
