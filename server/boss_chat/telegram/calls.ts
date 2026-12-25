import { setTimeout as wait } from 'node:timers/promises';
import { is_record } from '../../core/records.ts';
import { ANSWER_MS, LONGEST_WAIT_MS } from './configuration.ts';

/** Telegram answered no, and nothing happened. Each other failure has an unknown result. */
export class TelegramRefusal extends Error {
  readonly about_the_key: boolean;
  constructor(status: number) {
    super(`Telegram refused with ${status}`);
    this.about_the_key = status === 401;
  }
}
export type TelegramCall = <Result>(
  method: string,
  token: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  /** For a request that Telegram holds open. */
  held_for_ms?: number,
) => Promise<Result>;

/** Waits as long as Telegram says if there were too many calls. */
export function telegram_call(telegram_address: string): TelegramCall {
  return async <Result>(
    method: string,
    token: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    held_for_ms = 0,
  ) => {
    for (;;) {
      // The address holds the key, so it goes into no error and no log.
      const response = await fetch(`${telegram_address}bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS + held_for_ms)]),
      });
      const answer: unknown = await response.json().catch(() => null);
      const { status } = response;
      if (status === 429) {
        const { parameters } = is_record(answer) ? answer : {};
        const seconds = Number(is_record(parameters) && parameters.retry_after);
        await wait(seconds > 0 ? seconds * 1000 : LONGEST_WAIT_MS, undefined, { signal });
        continue;
      }
      if (is_record(answer) && answer.ok === true) return answer.result as Result;
      // 409: another program asks for the messages of this bot at the same time.
      if (is_record(answer) && status >= 400 && status < 500 && status !== 409)
        throw new TelegramRefusal(status);
      throw new Error(`Telegram gave no clear answer to ${method} (${status})`);
    }
  };
}
