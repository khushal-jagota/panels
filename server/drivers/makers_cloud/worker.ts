/** One turn of a cloud Worker: messages out, answers in, and the requests between them. */
import { TurnFailed, type Maker } from './contracts.ts';
import { NEW_TURN, type OpenMessage, type TaskRecord, type TurnFacts } from './record/index.ts';
import { read_requests, type Request } from './requests/read.ts';
import { results_text, type Requests } from './requests/run.ts';
import { FIRST_MESSAGE_END, NOTHING_CHANGED, worker_rules, type Code } from './rules.ts';
import { next_step } from './step.ts';

const WRONG_FORMS_IN_A_ROW = 3;
const LOST_ANSWERS_IN_A_ROW = 5;
const WAITING_START_MS = 5_000;
const REMIND_MS = 30 * 60_000;
const STOPPED = 'The User stopped your last turn.';
const STOPPED_HERE = 'The User stopped the turn here.';
const NOTHING_RAN = 'None of its open requests ran.';

/** What the chat shows. */
export interface Chat {
  text(words: string): void;
  /** Opens a step. The home counts a turn with an open step as busy. */
  step(title: string): (result?: string) => void;
}
export interface WorkerOptions {
  readonly maker: Maker;
  readonly record: TaskRecord;
  readonly requests: Requests;
  readonly ticket: () => Promise<{ stage: string } & Code>;
  readonly new_name: () => string;
  readonly now_ms: () => number;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

const first_line = (number: number, again: boolean) =>
  again
    ? `[Regular Staff ${number}, sent again]\nIf you had message ${number} already, do no work again and give the same answer again. If it is new to you, work on it now.`
    : `[Regular Staff ${number}]`;

export function create_worker(options: WorkerOptions) {
  const { maker, record, requests, now_ms, wait } = options;
  const step_now = () => next_step(record.facts, { now_ms: now_ms(), can_find: !!maker.find });
  const changed = () =>
    new TurnFailed(
      `${maker.label} changed how it answers a program. Regular Staff needs an update. Your Ticket is safe.`,
    );
  const gone = () =>
    new TurnFailed(
      `The task in ${maker.label} is gone. Restart the Worker. It then starts from the Ticket and the pushed code.`,
    );

  async function start(chat: Chat, signal: AbortSignal): Promise<string> {
    for (let told = false; ;) {
      signal.throwIfAborted();
      const { task } = record.facts;
      if (task && 'id' in task) return task.id;
      const step = step_now();
      if (step === 'give_up_start') {
        record.save({ task: null });
        throw new TurnFailed(
          `${maker.label} did not say if a task started, two times. Nothing ran twice. Try again later.`,
        );
      }
      if (step === 'find_start') {
        const found = await maker.find!(task!.name);
        if (found) record.save({ task: { id: found } });
        else await wait(maker.look_again_ms(now_ms() - task!.began_ms), signal);
        continue;
      }
      const name = options.new_name();
      const tries = (task?.tries ?? 0) + 1;
      record.save({ task: { name, began_ms: now_ms(), tries } });
      const started = await maker.start(name);
      if (started.state === 'started') record.save({ task: { id: started.task } });
      else if (started.state === 'unknown') {
        const next = [
          ...(maker.find ? ['I look for it for 10 minutes.'] : []),
          ...(tries === 1 ? ['Then I try one more time.'] : []),
        ];
        chat.text([`It is not known if the task in ${maker.label} started.`, ...next].join(' '));
      } else {
        record.save({ task: null });
        if (started.state === 'refused') throw new TurnFailed(started.words);
        if (started.state === 'changed') throw changed();
        if (started.words && !told) {
          chat.text(started.words);
          told = true;
        }
        await wait(WAITING_START_MS, signal);
      }
    }
  }
  async function send(task: string, signal: AbortSignal): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      signal.throwIfAborted();
      const { number, text, tried } = record.facts.open!;
      record.save_open({ tried: true });
      const sent = await maker.send(task, number, `${first_line(number, tried)}\n${text}`);
      if (sent.state === 'sent') return record.save_open({ sent: true });
      if (sent.state === 'refused') throw new TurnFailed(sent.words);
      if (sent.state === 'gone') throw gone();
      if (sent.state === 'changed') throw changed();
      if (sent.state === 'unknown' && tries === 3)
        throw new TurnFailed(`${maker.label} did not take the message. Try again later.`);
      await wait(sent.state === 'busy' ? 10_000 : 5_000, signal);
    }
  }
  /** Sends the open message if it did not go out, and waits for the answer to it. */
  async function answer(chat: Chat, signal: AbortSignal): Promise<string> {
    const { answer: saved } = record.facts.open!;
    if (saved !== undefined) return saved;
    const task = await start(chat, signal);
    const since = now_ms();
    let reminded = false;
    for (let lost = 0; ;) {
      if (step_now() === 'send') await send(task, signal);
      signal.throwIfAborted();
      const read = await maker.read(task, record.facts.open!.number);
      if (read.state === 'ended') {
        record.save_open({ answer: read.answer });
        return read.answer;
      }
      if (read.state === 'gone') throw gone();
      if (read.state === 'changed') throw changed();
      if (read.state === 'failed') throw new TurnFailed(read.words);
      if (read.state === 'lost') {
        signal.throwIfAborted();
        // After a stop, nobody wants this answer any more.
        if (record.facts.open!.stopped) return '';
        lost += 1;
        if (lost === LOST_ANSWERS_IN_A_ROW)
          throw new TurnFailed(`The answer of ${maker.label} did not arrive. Try again later.`);
        record.save_open({ sent: false });
        continue;
      }
      if (maker.remind && !reminded && now_ms() - since >= REMIND_MS) {
        reminded = true;
        chat.text(await maker.remind(task, record.facts.open!.number));
      }
      await wait(maker.look_again_ms(now_ms() - since), signal);
    }
  }
  async function results(
    { number, stage }: OpenMessage,
    asked: readonly Request[],
    chat: Chat,
    signal: AbortSignal,
  ): Promise<string> {
    const done: { request: Request; result: string }[] = [];
    for (const [index, request] of asked.entries()) {
      signal.throwIfAborted();
      const end = chat.step(request.command);
      let result: string | undefined;
      try {
        result = await requests.run_request(request, index + 1, stage, signal);
      } finally {
        end(result);
      }
      done.push({ request, result });
    }
    return results_text(number, done);
  }
  /** What became of the requests of an answer that does not go on. */
  async function ends_of({ number }: OpenMessage, asked: readonly Request[]): Promise<string> {
    const ends: { request: Request; result: string }[] = [];
    for (const [index, request] of asked.entries())
      ends.push({ request, result: await requests.end_of(request, index + 1) });
    return results_text(number, ends);
  }
  const waiting = async <T>(chat: Chat, work: () => Promise<T>): Promise<T> => {
    const end = chat.step(`Works in ${maker.label}`);
    try {
      return await work();
    } finally {
      end();
    }
  };
  async function compose(
    words: string,
    signal: AbortSignal,
    turn: TurnFacts = record.facts.turn ?? NEW_TURN,
  ): Promise<void> {
    const number = record.facts.last_number + 1;
    const { stage, ...code } = await options.ticket();
    const text =
      number === 1
        ? `${worker_rules(maker, code)}\n\n# Your first message\n${words}\n\n${FIRST_MESSAGE_END}`
        : words;
    record.save({
      last_number: number,
      waiting_words: '',
      turn,
      open: {
        ...{ number, text, stage },
        // A stop during the look at the Ticket came too early to mark this message.
        ...{ tried: false, sent: false, stopped: signal.aborted, requests: {} },
      },
    });
  }
  /** What an earlier turn left open: its answer, and the requests that did not run. */
  async function finish_open(chat: Chat, signal: AbortSignal): Promise<string> {
    const { open } = record.facts;
    if (!open) return '';
    // It never left, and its words are in no other message.
    if (!open.sent && open.stopped && open.text === NOTHING_CHANGED) return '';
    if (!open.sent && open.stopped) return `${open.text}\n\n${STOPPED_HERE}\n\n`;
    const text = await waiting(chat, () => answer(chat, signal));
    const read = read_requests(text, open.number);
    if (read.state !== 'requests') {
      if (open.stopped) return `${STOPPED} ${NOTHING_RAN}\n\n`;
      if (read.state === 'wrong')
        return `The block of your last answer had a wrong form, so nothing ran. ${read.words}\n\n`;
      chat.text(text);
      return '';
    }
    if (open.stopped)
      return `${STOPPED} This is how each of its requests ended:\n${await ends_of(open, read.requests)}\n\n`;
    const left = read.requests.some((_, index) => open.requests[index + 1]?.result === undefined);
    if (left && (await options.ticket()).stage !== open.stage) {
      record.save({ turn: NEW_TURN });
      return `The Ticket is at another Stage now. This is how each request of your last answer ended:\n${await ends_of(open, read.requests)}\n\n`;
    }
    return `${await results(open, read.requests, chat, signal)}\n\n`;
  }
  async function run_turn(prompt: string, chat: Chat, signal: AbortSignal): Promise<void> {
    const { waiting_words, open: left } = record.facts;
    const words = waiting_words ? `${waiting_words}\n\n${prompt}` : prompt;
    // A message that is still open and was not stopped: a restart cut this turn.
    record.save({ waiting_words: words, ...(!left || left.stopped ? { turn: NEW_TURN } : {}) });
    await compose((await finish_open(chat, signal)) + words, signal);
    for (let wrong_forms = 0; ;) {
      const open = record.facts.open!;
      const text = await waiting(chat, () => answer(chat, signal));
      const read = read_requests(text, open.number);
      if (read.state === 'none') {
        chat.text(text);
        signal.throwIfAborted();
        const { changed: did, reminded } = record.facts.turn ?? NEW_TURN;
        if (did || reminded) return record.save({ open: null });
        await compose(NOTHING_CHANGED, signal, { changed: false, reminded: true });
        continue;
      }
      if (read.state === 'wrong') {
        wrong_forms += 1;
        if (wrong_forms === WRONG_FORMS_IN_A_ROW) {
          record.save({ open: null });
          throw new TurnFailed(
            `The Worker in ${maker.label} wrote its requests in a wrong form three times. The last problem: ${read.words}`,
          );
        }
        await compose(
          `Nothing ran. ${read.words} Write the block again, with "reply_to": ${record.facts.last_number + 1}.`,
          signal,
        );
        continue;
      }
      wrong_forms = 0;
      if (read.rest) chat.text(read.rest);
      await compose(await results(open, read.requests, chat, signal), signal);
    }
  }
  return {
    async turn(prompt: string, chat: Chat, signal: AbortSignal): Promise<void> {
      try {
        await run_turn(prompt, chat, signal);
      } catch (error) {
        // This turn ended. The next one does not send its reminder again.
        if (error instanceof TurnFailed) {
          const { open } = record.facts;
          record.save({ turn: NEW_TURN, open: open?.text === NOTHING_CHANGED ? null : open });
        }
        throw error;
      }
    },
    async stop(): Promise<void> {
      const { task, waiting_words } = record.facts;
      record.save_open({ stopped: true });
      if (waiting_words) record.save({ waiting_words: `${waiting_words}\n\n${STOPPED_HERE}` });
      if (task && 'id' in task) await maker.stop(task.id);
    },
  };
}
export type CloudWorker = ReturnType<typeof create_worker>;
