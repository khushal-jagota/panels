// Puts past work into a memory of its own, one piece at a time and oldest first, with the learning
// that new work has. No server runs, so nothing here has an account, a schedule or a message.
// Use: node run.ts list <home>                              one line of JSON for each piece
//      node run.ts learn <home> <list> <most dollars>       goes on where it stopped
//      node run.ts read <home> <list> <most dollars>        only the small model, and `learn` uses its answers
//      node run.ts pages <home> <folder>                    writes each page to a file, to check it
//      node run.ts guidance <home> <most dollars> [type/stage…]
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  BackendHttpRuntime,
  BackendSnapshot,
} from '../../../conversation/snapshot/contracts.ts';
import type { Config } from '../../../core/config.ts';
import { createDatabase } from '../../../core/database/index.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import { ClaudeUsageAdapter } from '../../../drivers/claude/runtime/allowance_usage.ts';
import { read_claude_usage } from '../../../drivers/claude/runtime/usage.ts';
import { AgentAnswerRefused } from '../../../drivers/core/question.ts';
import { BUILT_IN_DRIVERS } from '../../../drivers/built_in.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { load_worker_runtime_definitions } from '../../../worker_types/configuration.ts';
import { create_memory } from '../../composition.ts';
import { read_reading, reading_questions } from '../../learning/note.ts';
import type { QueuedWork } from '../../learning/queue.ts';
import { read_day_work, read_ticket_work } from '../../learning/records.ts';
import { past_work, type PastWork } from './past_work.ts';

const TIME_ZONE = 'Europe/London';
const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-6'];
const NEVER = Number.MAX_SAFE_INTEGER;
const CLOSE_SECONDS = 60;
const LOOK_MS = 500;
// All Workers share the plan of the machine.
const READS_AT_ONCE = 1;
const PLAN_CHECK_MS = 300_000;
const MOST_OF_PLAN = { five_hour: 80, seven_day: 90 };

const [command, folder, ...rest] = process.argv.slice(2) as [string, string, ...string[]];
const home = resolve(folder);
const log = join(home, 'cost-of-each-question.jsonl');
const pieces = join(home, 'cost-of-each-piece.jsonl');
const db_path = join(home, 'planner.db');
if (!existsSync(db_path)) throw new Error('The home has no database.');
const database = createDatabase(db_path);
const lines_of = <T>(path: string): T[] =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T)
    : [];

if (command === 'list') {
  for (const one of database.read((sql) => past_work(sql, TIME_ZONE)))
    console.log(JSON.stringify(one));
  database.close();
  process.exit(0);
}

interface Question {
  readonly kind: string;
  readonly dollars: number | null;
  readonly seconds: number;
  readonly failed: boolean;
}
process.env.IMPORT_CLAUDE = process.env.PLAN_CLAUDE_EXECUTABLE ?? 'claude';
process.env.IMPORT_LOG = log;
process.env.IMPORT_READINGS = process.env.IMPORT_READINGS ?? join(dirname(home), 'readings');
process.env.PLAN_CLAUDE_EXECUTABLE = join(import.meta.dirname, 'logged_agent.mjs');
database.read(load_worker_runtime_definitions);
const driver = BUILT_IN_DRIVERS.find(({ driver_kind }) => driver_kind === 'claude')!;
const snapshot = {
  backend_key: 'claude',
  installed: true,
  identity: null,
  available_models: MODELS.map((model_id) => ({ model_id })),
} as unknown as BackendSnapshot;
const one_shot_children = new OneShotChildren();
const memory = create_memory({
  config: { db_path, port: 9 } as Config,
  database,
  core: undefined,
  backends: {
    backend_ids: ['claude' as BackendInstanceId],
    machine_catalog: () => null,
    backend_snapshots: { retained: () => snapshot },
    driver_of: () => driver,
  } as unknown as BackendHttpRuntime,
  child_processes: new ChildProcesses(),
  one_shot_children,
  announce: () => {},
});
let stopped = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    console.log('Stops after this piece.');
    stopped = true;
  });
const plan = new ClaudeUsageAdapter({
  read_usage: ({ signal }) =>
    read_claude_usage(process.env.IMPORT_CLAUDE!, one_shot_children, {
      signal: signal ?? one_shot_children.signal,
      environment: process.env,
      stop_options: () => undefined,
    }),
  now: () => new Date(),
});
let plan_checked = 0;
/** Leaves the last part of the plan to the other Workers. */
async function look_at_plan(): Promise<void> {
  if (Date.now() - plan_checked < PLAN_CHECK_MS) return;
  plan_checked = Date.now();
  const { outcome, detail, windows } = await plan.refresh();
  if (outcome !== 'succeeded') console.log(`The plan is not known: ${detail}`);
  for (const { kind, model_scope, used_percent, resets_at } of windows) {
    console.log(
      `plan ${kind} ${model_scope ?? ''} ${used_percent}%, new at ${resets_at?.toISOString()}`,
    );
    if (used_percent < MOST_OF_PLAN[kind]) continue;
    console.log('Stops, because the limit of the plan is near.');
    stopped = true;
  }
}

type Name = Pick<QueuedWork, 'kind' | 'subject_id' | 'moment'>;
const row = ({ kind, subject_id, moment }: Name) =>
  database.read((sql) =>
    sql.get<QueuedWork>('SELECT * FROM learning_work WHERE kind=? AND subject_id=? AND moment=?', [
      kind,
      subject_id,
      moment,
    ]),
  );
/** The guidance is written when it is asked for, and not in the middle of the notes. */
const hold_guidance = () =>
  database.write((tx) =>
    tx.run(
      "UPDATE learning_work SET next_try_at=? WHERE kind IN ('guidance','advice') AND state='read'",
      [NEVER],
    ),
  );
const all_pages = async (): Promise<{ slug: string; type: string }[]> => {
  const all: { slug: string; type: string }[] = [];
  for (let offset = 0; ; offset += 100) {
    const { text } = await memory.front.use_for_learning('list_pages', {
      source_id: 'default',
      limit: 100,
      offset,
    });
    const found = JSON.parse(text) as { slug: string; type: string }[];
    all.push(...found);
    if (found.length < 100) return all;
  }
};
const pages = async (): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  for (const { type } of await all_pages()) counts[type] = (counts[type] ?? 0) + 1;
  return counts;
};
const spent = () => lines_of<Question>(log).reduce((sum, { dollars }) => sum + (dollars ?? 0), 0);
/** Waits until the row is done or set aside, and writes down what it cost. */
async function finish(name: Name, about: object): Promise<string> {
  const before = lines_of<Question>(log).length;
  const memory_before = await pages();
  const began = Date.now();
  memory.learning.try_again();
  let state = row(name)?.state;
  // A stop waits for the piece, because half of a piece is paid again.
  while (state === 'read' || state === 'file') {
    await sleep(LOOK_MS);
    state = row(name)?.state;
  }
  const by_kind: Record<string, { dollars: number; seconds: number; times: number }> = {};
  for (const { kind, dollars, seconds } of lines_of<Question>(log).slice(before)) {
    const sum = (by_kind[kind] ??= { dollars: 0, seconds: 0, times: 0 });
    sum.dollars += dollars ?? 0;
    sum.seconds += seconds;
    sum.times++;
  }
  const dollars = Object.values(by_kind).reduce((sum, one) => sum + one.dollars, 0);
  const seconds = Math.round((Date.now() - began) / 1000);
  const result = {
    ...about,
    state,
    note: row(name)?.note ?? null,
    dollars,
    seconds,
    by_kind,
    memory_before,
  };
  appendFileSync(pieces, `${JSON.stringify(result)}\n`, { mode: 0o600 });
  console.log(`${state} $${dollars.toFixed(2)} ${seconds}s`, JSON.stringify(about));
  return state ?? 'gone';
}

try {
  await memory.front.change({
    enabled: true,
    only_my_taste: false,
    notes_model: { backend_key: 'claude', model_id: null },
    memory_model: { backend_key: 'claude', model_id: null },
    setup_step: null,
    days_between_nights: 7,
    time_zone: TIME_ZONE,
  });
  await memory.front.settled();
  if (memory.front.ready === null) throw new Error('The memory did not start.');
  // Only the learning, for its own next tries. The night and the sources stay off.
  // It files each piece that waits, so a reading must not start it.
  if (command === 'learn' || command === 'guidance') memory.learning.start();
  const [first, ...others] = rest;
  const most = Number(command !== 'guidance' ? others[0] : first);
  if (command !== 'pages' && !(most > 0))
    throw new Error('Say the most dollars that this home may cost.');
  const now = () => Math.floor(Date.now() / 1000);
  if (command === 'learn') {
    for (const { kind, subject_id, moment, title, date, words } of lines_of<PastWork>(first!)) {
      const name = { kind, subject_id, moment };
      if (row(name)?.state === 'done') continue;
      await look_at_plan();
      if (stopped) break;
      if (spent() >= most) {
        console.log(`Stops, because $${spent().toFixed(2)} is spent.`);
        break;
      }
      database.write((tx) =>
        tx.run(
          `INSERT OR IGNORE INTO learning_work(kind,subject_id,moment,state,next_try_at,created_at,updated_at)
           VALUES(?,?,?,'read',0,?,?)`,
          [kind, subject_id, moment, now(), now()],
        ),
      );
      const state = await finish(name, { kind, subject_id, title, date, words });
      hold_guidance();
      // Newer work must not go in before the older one, so a failure stops the run.
      if (state !== 'done') break;
    }
  } else if (command === 'read') {
    const list = lines_of<PastWork>(first!);
    let no_view = 0;
    let unread = 0;
    const read_next = async (): Promise<void> => {
      for (let one = list.shift(); one; one = list.shift()) {
        await look_at_plan();
        if (stopped || spent() >= most) return void unread++;
        const { kind, subject_id, moment } = one;
        const work = database.read((sql) =>
          kind === 'ticket'
            ? read_ticket_work(sql, subject_id, TIME_ZONE)
            : read_day_work(sql, subject_id, moment, TIME_ZONE),
        );
        try {
          const ask = async () => {
            const answers: string[] = [];
            for (const text of reading_questions(work))
              answers.push(
                (await memory.front.run_agent({ size: 'small', text, uses_memory: false })).text,
              );
            return read_reading(answers);
          };
          // A small model sometimes writes JSON with a fault.
          const { note } = await ask().catch((error: unknown) => {
            if (error instanceof AgentAnswerRefused) throw error;
            return ask();
          });
          const views = Object.values(note).flat().length;
          if (views === 0) no_view++;
          appendFileSync(join(home, 'readings.jsonl'), `${JSON.stringify({ ...one, views })}\n`, {
            mode: 0o600,
          });
        } catch (error) {
          if (error instanceof AgentAnswerRefused && error.refusal !== 'failed') stopped = true;
          unread++;
          console.error(`Not read: ${kind} ${subject_id}`, error);
        }
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, read_next));
    console.log({ no_view, not_read: unread + list.length });
  } else if (command === 'pages') {
    for (const { slug } of await all_pages()) {
      const { text } = await memory.front.use_for_learning('get_page', {
        slug,
        source_id: 'default',
        include_content: true,
      });
      const path = join(resolve(first!), `${slug}.md`);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, (JSON.parse(text) as { content: string }).content, { mode: 0o600 });
    }
  } else if (command === 'guidance') {
    const waiting = database
      .read((sql) =>
        sql.all<Name>(
          "SELECT kind,subject_id,moment FROM learning_work WHERE kind IN ('guidance','advice') AND state='read' ORDER BY kind,subject_id",
        ),
      )
      .filter(({ subject_id }) => !others.length || others.includes(subject_id));
    for (const name of waiting) {
      await look_at_plan();
      if (stopped || spent() >= most) break;
      database.write((tx) =>
        tx.run(
          'UPDATE learning_work SET next_try_at=0 WHERE kind=? AND subject_id=? AND moment=?',
          [name.kind, name.subject_id, name.moment],
        ),
      );
      await finish(name, name);
    }
  } else throw new Error(`No command ${command}.`);
  console.log(`This home cost $${spent().toFixed(2)}.`, await pages());
} finally {
  await memory.close({ deadline: performance.now() / 1000 + CLOSE_SECONDS });
  database.close();
}
process.exit(0);
