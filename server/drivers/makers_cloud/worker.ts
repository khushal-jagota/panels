/** One turn of a cloud Worker: messages out, answers in, and the requests between them. */
import { TurnFailed, type Maker } from './contracts.ts';
import { NEW_TURN, type OpenMessage, type TaskRecord, type TurnFacts } from './record/index.ts';
import { read_requests, type Request } from './requests/read.ts';
import { results_text, type Requests } from './requests/run.ts';
import { FIRST_MESSAGE_END, NOTHING_CHANGED, worker_rules, type Code } from './rules.ts';

const WRONG_FORMS_IN_A_ROW = 3;
const START_TRIES = 2;
const LOST_ANSWERS_IN_A_ROW = 5;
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
  readonly ticket: (with_project?: boolean) => Promise<{ stage: string } & Code>;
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
  const changed = () =>
    new TurnFailed(
      `${maker.label} changed how it answers a program. Regular Staff needs an update. Your Ticket is safe.`,
    );
  const gone = () =>
    new TurnFailed(
      `The task in ${maker.label} is gone. Restart the Worker. It then starts from the Ticket and the pushed code.`,
    );

  async function start(chat: Chat, signal: AbortSignal): Promise<string> {
    for (;;) {
      signal.throwIfAborted();
      const { task } = record.facts;
      if (task && 'id' in task) return task.id;
      const tries = (task?.tries ?? 0) + 1;
      if (tries > START_TRIES) {
        record.save({ task: null });
        throw new TurnFailed(
          `${maker.label} did not say if a task started, two times. Nothing ran twice. Try again later.`,
        );
      }
      const reason = await maker.cannot_start?.();
      signal.throwIfAborted();
      if (reason) throw new TurnFailed(reason);
      record.save({ task: { tries } });
      const started = await maker.start(options.new_name());
      if (started.state === 'started') record.save({ task: { id: started.task } });
      else if (started.state === 'unknown') {
        chat.text(
          `It is not known if the task in ${maker.label} started.${tries < START_TRIES ? ' I try one more time.' : ''}`,
        );
      } else {
        record.save({ task: null });
        if (started.state === 'refused') throw new TurnFailed(started.words);
        throw changed();
      }
    }
  }
  async function send(task: string, signal: AbortSignal): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      signal.throwIfAborted();
      const { number, text, tried } = record.facts.open!;
      record.save_open({ tried: true });
      const sent = await maker.send(task, number, `${first_line(number, tried)}\n${text}`);
      if (sent.state === 'sent') return record.save_open({ sent: true, sent_ms: now_ms() });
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
    const began = now_ms();
    /** Also over a restart, so a task that is dead cannot begin a new wait. */
    const since = () => now_ms() - (record.facts.open!.sent_ms ?? began);
    // After a Stop, the next message waits only for this answer, so it asks at once.
    let remind_at = record.facts.open!.stopped ? 0 : REMIND_MS;
    for (let lost = 0; ;) {
      if (!record.facts.open!.sent) await send(task, signal);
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
      if (maker.remind && since() >= remind_at) {
        remind_at = since() + REMIND_MS;
        const asked = await maker.remind(task, record.facts.open!.number);
        // The next message sends the open one again, and does not wait for its answer first.
        if (asked.state !== 'reminded') record.save_open({ sent: false });
        if (asked.state === 'gone') throw gone();
        if (asked.state === 'changed') throw changed();
        if (asked.state === 'refused') throw new TurnFailed(asked.words);
        chat.text(asked.words);
      }
      await wait(maker.look_again_ms(since()), signal);
    }
  }
  async function results(
    { number }: OpenMessage,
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
        result = await requests.run_request(
          request,
          index + 1,
          async () => (await options.ticket()).stage,
          signal,
        );
      } finally {
        end(result);
      }
      done.push({ request, result });
    }
    return results_text(number, done);
  }
  /** What became of the requests of an answer that does not go on. */
  async function ends_of(
    { number }: OpenMessage,
    asked: readonly Request[],
    resume?: AbortSignal,
  ): Promise<string> {
    const ends: { request: Request; result: string }[] = [];
    for (const [index, request] of asked.entries())
      ends.push({ request, result: await requests.end_of(request, index + 1, resume) });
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
    const { stage, ...code } = await options.ticket(number === 1);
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
      return `The Ticket is at another Stage now. This is how each request of your last answer ended:\n${await ends_of(open, read.requests, signal)}\n\n`;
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
