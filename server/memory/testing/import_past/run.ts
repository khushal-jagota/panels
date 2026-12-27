// Puts past work into a memory of its own, one piece at a time and oldest first, with the learning
// that new work has. No server runs, so nothing here has an account, a schedule or a message.
// A file agent.txt in the home with the word codex gives the work to Codex. Claude does it without.
// Use: node run.ts list <home>                        one line of JSON for each piece
//      node run.ts learn <home> <list> <pieces>       reads and files the first pieces of the list,
//                                                     and goes on where it stopped
//      node run.ts check <home> <list> <pieces>       which words of the User did not count, and three
//                                                     lists of the lessons with the marks of a reader
//      node run.ts compare <home> <first home>        the lessons of both runs for each piece, after
//                                                     `check` in both homes
//      node run.ts ask-again <home> <questions> <times>
//                                                     asks the second reader again about each page in a
//                                                     file with its earlier questions
//      node run.ts remove <home> <page…>              takes pages out that must not stand
//      node run.ts pages <home> <folder>              writes each page to a file, to check it
//      node run.ts guidance <home> [type/stage…]
import { without_secrets } from './secrets.ts';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  BackendHttpRuntime,
  BackendSnapshot,
} from '../../../conversation/snapshot/contracts.ts';
import type { Config } from '../../../core/config.ts';
import { backend_executable_path } from '../../../conversation/snapshot/environment.ts';
import { createDatabase } from '../../../core/database/index.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import { ClaudeUsageAdapter } from '../../../drivers/claude/runtime/allowance_usage.ts';
import { read_claude_usage } from '../../../drivers/claude/runtime/usage.ts';
import { CodexUsageAdapter } from '../../../drivers/codex/runtime/allowance_usage.ts';
import { read_codex_rate_limits } from '../../../drivers/codex/runtime/usage.ts';
import { BUILT_IN_DRIVERS } from '../../../drivers/built_in.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { load_worker_runtime_definitions } from '../../../worker_types/configuration.ts';
import { create_memory } from '../../composition.ts';
import { LearnedPages } from '../../learning/pages.ts';
import type { QueuedWork } from '../../learning/queue.ts';
import { ask_again, type AskedAgain, type KeptQuestion } from './ask_again.ts';
import { check_words, words_report, type KeptAnswer } from './check_words.ts';
import { compare_runs, type ComparedMark, type RunItem } from './compare.ts';
import { three_lists, type Mark, type ReaderAnswer } from './lists.ts';
import { past_work, type PastWork } from './past_work.ts';

const TIME_ZONE = 'Europe/London';
/** The memory takes the newest small and middle model of these. */
const MODELS = {
  claude: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
  codex: ['gpt-6-luna', 'gpt-6.2-sol'],
};
const NEVER = Number.MAX_SAFE_INTEGER;
const CLOSE_SECONDS = 60;
const LOOK_MS = 500;
// Other Workers use the same plan.
const PLAN_CHECK_MS = 300_000;
const MOST_OF_PLAN = {
  // The User wants this login used up. An empty one loses nothing: the memory waits and tries again.
  claude: { five_hour: Infinity, seven_day: Infinity },
  codex: { five_hour: 80, seven_day: 40 },
};

const [command, folder, ...rest] = process.argv.slice(2) as [string, string, ...string[]];
const home = resolve(folder);
const log = join(home, 'cost-of-each-question.jsonl');
const pieces = join(home, 'cost-of-each-piece.jsonl');
const answers = join(home, 'answers.jsonl');
const piece_now = join(home, 'piece-now.txt');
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

type Name = Pick<QueuedWork, 'kind' | 'subject_id' | 'moment'>;
const row = ({ kind, subject_id, moment }: Name) =>
  database.read((sql) =>
    sql.get<QueuedWork & { next_try_at: number }>(
      'SELECT * FROM learning_work WHERE kind=? AND subject_id=? AND moment=?',
      [kind, subject_id, moment],
    ),
  );
const id_of = ({ kind, subject_id, moment }: Name) => `${kind} ${subject_id} ${moment}`;
/** The number is always from the start of the list, so the same command goes on after a break. */
function first_pieces(): PastWork[] {
  const count = Number(rest[1]);
  if (!(count > 0)) throw new Error('Say how many pieces of the list.');
  return lines_of<PastWork>(rest[0]!).slice(0, count);
}
if (command === 'check') {
  const kept = Map.groupBy(lines_of<KeptAnswer>(answers), ({ piece }) => piece);
  const checked = [];
  for (const one of first_pieces())
    checked.push(await check_words(database, one, kept.get(id_of(one)) ?? [], TIME_ZONE));
  const { text, counts } = words_report(checked);
  writeFileSync(join(home, 'check.md'), text, { mode: 0o600 });
  const marks = lines_of<Mark>(join(home, 'marks.jsonl'));
  const reader = lines_of<ReaderAnswer>(join(home, 'second-reader.jsonl'));
  const lists = three_lists(database, home, checked, marks, reader);
  writeFileSync(join(home, 'lists.html'), lists.html, { mode: 0o600 });
  writeFileSync(join(home, 'to-mark.txt'), lists.to_mark, { mode: 0o600 });
  writeFileSync(join(home, 'items.json'), JSON.stringify(lists.items), { mode: 0o600 });
  console.log(counts, lists.counts);
  database.close();
  process.exit(0);
}

if (command === 'compare') {
  const [first, second] = [resolve(rest[0]!), home].map(
    (one) => JSON.parse(readFileSync(join(one, 'items.json'), 'utf8')) as RunItem[],
  );
  const marks = lines_of<ComparedMark>(join(home, 'compared-marks.jsonl'));
  const { html, to_mark, counts } = compare_runs(first!, second!, marks);
  writeFileSync(join(home, 'compared.html'), html, { mode: 0o600 });
  writeFileSync(join(home, 'to-compare.txt'), to_mark, { mode: 0o600 });
  console.log(counts);
  database.close();
  process.exit(0);
}

interface Question {
  readonly kind: string;
  readonly dollars: number | null;
  readonly seconds: number;
  readonly input: number;
  readonly from_cache: number;
  readonly output: number;
  readonly failed: boolean;
}
const agent_file = join(home, 'agent.txt');
const agent = existsSync(agent_file) ? readFileSync(agent_file, 'utf8').trim() : 'claude';
if (agent !== 'claude' && agent !== 'codex') throw new Error(`No agent ${agent}.`);
const most_of_plan = MOST_OF_PLAN[agent];
const program = backend_executable_path(agent, process.env);
if (program === null) throw new Error(`${agent} is not installed.`);
process.env.IMPORT_AGENT = agent;
process.env.IMPORT_PROGRAM = program;
process.env.IMPORT_LOG = log;
process.env.IMPORT_ANSWERS = answers;
process.env.IMPORT_PIECE = piece_now;
const logged = join(import.meta.dirname, 'logged_agent.mjs');
if (agent === 'claude') process.env.PLAN_CLAUDE_EXECUTABLE = logged;
else {
  // Codex has no setting for its program, so the first folder of the path has one with its name.
  const programs = join(home, 'programs');
  mkdirSync(programs, { recursive: true, mode: 0o700 });
  rmSync(join(programs, agent), { force: true });
  symlinkSync(logged, join(programs, agent));
  process.env.PATH = [programs, process.env.PATH].join(delimiter);
  if (backend_executable_path(agent, process.env) !== join(programs, agent))
    throw new Error('The memory does not find the program that writes down each question.');
}
database.read(load_worker_runtime_definitions);
const driver = BUILT_IN_DRIVERS.find(({ driver_kind }) => driver_kind === agent)!;
const snapshot = {
  backend_key: agent,
  installed: true,
  identity: null,
  available_models: MODELS[agent].map((model_id) => ({ model_id })),
} as unknown as BackendSnapshot;
const one_shot_children = new OneShotChildren();
const child_processes = new ChildProcesses();
const memory = create_memory({
  config: { db_path, port: 9 } as Config,
  database,
  core: undefined,
  backends: {
    backend_ids: [agent as BackendInstanceId],
    machine_catalog: () => null,
    backend_snapshots: { retained: () => snapshot },
    driver_of: () => driver,
  } as unknown as BackendHttpRuntime,
  child_processes,
  one_shot_children,
  announce: () => {},
});
let stopped = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    console.log('Stops after this piece.');
    stopped = true;
  });
const plan =
  agent === 'codex'
    ? new CodexUsageAdapter({
        executable_path: () => program,
        read_codex_rate_limits: (executable, options) =>
          read_codex_rate_limits(executable, options, { child_processes }),
        now: () => new Date(),
      })
    : new ClaudeUsageAdapter({
        read_usage: ({ signal }) =>
          read_claude_usage(program, one_shot_children, {
            signal: signal ?? one_shot_children.signal,
            environment: process.env,
            stop_options: () => undefined,
          }),
        now: () => new Date(),
      });
let plan_checked = 0;
/** Leaves the last part of the plan to the other Workers. */
async function look_at_plan(is_last = false): Promise<void> {
  if (!is_last && Date.now() - plan_checked < PLAN_CHECK_MS) return;
  plan_checked = Date.now();
  const { outcome, detail, windows } = await plan.refresh();
  if (outcome !== 'succeeded') console.log(`The plan is not known: ${detail}`);
  for (const { kind, model_scope, used_percent, resets_at } of windows) {
    console.log(
      `plan ${kind} ${model_scope ?? ''} ${used_percent}%, new at ${resets_at?.toISOString()}`,
    );
    // A model with a limit of its own does no work here.
    if (model_scope !== null || used_percent < most_of_plan[kind]) continue;
    console.log('Stops, because the limit of the plan is near.');
    stopped = true;
  }
}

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
  // Between two tries nothing is open, so a stop does not wait there.
  const is_between_tries = () =>
    (row(name)?.next_try_at ?? 0) > Date.now() / 1000 + CLOSE_SECONDS / 4;
  while ((state === 'read' || state === 'file') && !(stopped && is_between_tries())) {
    await sleep(LOOK_MS);
    state = row(name)?.state;
  }
  const by_kind: Record<
    string,
    { dollars: number; seconds: number; times: number; input: number; output: number }
  > = {};
  for (const { kind, dollars, seconds, input, from_cache, output } of lines_of<Question>(log).slice(
    before,
  )) {
    const sum = (by_kind[kind] ??= { dollars: 0, seconds: 0, times: 0, input: 0, output: 0 });
    sum.dollars += dollars ?? 0;
    sum.seconds += seconds;
    sum.times++;
    sum.input += input + from_cache;
    sum.output += output;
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
    notes_model: { backend_key: agent, model_id: null },
    memory_model: { backend_key: agent, model_id: null },
    setup_step: null,
    days_between_nights: 7,
    time_zone: TIME_ZONE,
  });
  await memory.front.settled();
  if (memory.front.ready === null) throw new Error('The memory did not start.');
  // Only the learning, for its own next tries. The night and the sources stay off.
  // It files each piece that waits, so a look at the pages must not start it.
  if (command === 'learn' || command === 'guidance') memory.learning.start();
  const now = () => Math.floor(Date.now() / 1000);
  if (command === 'learn') {
    for (const { kind, subject_id, moment, title, date, words } of first_pieces()) {
      const name = { kind, subject_id, moment };
      if (row(name)?.state === 'done') continue;
      await look_at_plan();
      if (stopped) break;
      writeFileSync(piece_now, id_of(name), { mode: 0o600 });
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
    await look_at_plan(true);
  } else if (command === 'ask-again') {
    const file = join(home, 'asked-again.jsonl');
    writeFileSync(piece_now, command, { mode: 0o600 });
    await look_at_plan();
    if (!stopped)
      await ask_again({
        database,
        questions: lines_of<KeptQuestion>(rest[0]!),
        times: Number(rest[1]),
        asked: lines_of<AskedAgain>(file),
        ask: async (text) =>
          (await memory.front.run_agent({ size: 'middle', text, uses_memory: false })).text,
        keep: async (result) => {
          appendFileSync(file, `${JSON.stringify(result)}\n`, { mode: 0o600 });
          console.log(result.time, result.fault ?? 'stands', '|', result.title);
          await look_at_plan();
          return !stopped;
        },
      });
    await look_at_plan(true);
  } else if (command === 'remove') {
    const learned = new LearnedPages(memory.front);
    const there = new Set((await all_pages()).map(({ slug }) => slug));
    const unknown = rest.filter((slug) => !there.has(slug));
    if (unknown.length) throw new Error(`No page ${unknown.join(', ')}.`);
    for (const slug of rest) await learned.remove(slug);
  } else if (command === 'take-keys-out') {
    // GBrain writes the page itself, so its own record of the page stays right.
    const learned = new LearnedPages(memory.front);
    for (const slug of rest)
      for (const { content } of await learned.read([slug])) {
        const { text, found } = without_secrets(content);
        if (found) await learned.write(slug, text);
        console.log(found, slug);
      }
  } else if (command === 'pages') {
    for (const { slug } of await all_pages()) {
      const { text } = await memory.front.use_for_learning('get_page', {
        slug,
        source_id: 'default',
        include_content: true,
      });
      const path = join(resolve(rest[0]!), `${slug}.md`);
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
      .filter(({ subject_id }) => !rest.length || rest.includes(subject_id));
    for (const name of waiting) {
      await look_at_plan();
      if (stopped) break;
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
