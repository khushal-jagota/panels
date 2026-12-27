#!/usr/bin/env node
// Stands in front of the program of Claude or Codex. It writes down what each question cost, and it keeps the
// answers about the words of the User, so that `check` can show which words did not count. It never
// gives an old answer: the memory asks two times who wrote a text, and compares both answers.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const {
  IMPORT_AGENT: agent,
  IMPORT_PROGRAM: real,
  IMPORT_LOG: log,
  IMPORT_ANSWERS: answers,
  IMPORT_PIECE: piece,
  // Another model and its effort for the second reader alone, such as "claude-opus-5-6 medium".
  IMPORT_READER: reader,
  ...env
} = process.env;
const args = process.argv.slice(2);
let text = '';
for await (const part of process.stdin) text += part;

const is_codex = agent === 'codex';
const model_at = args.indexOf(is_codex ? '-m' : '--model') + 1;
const STARTS = {
  'You read work that is finished': 'reading',
  'A person wrote the messages below': 'writers',
  'An agent wrote a page about': 'second_reader',
  'Agents that work for a User keep a page': 'second_reader',
  'Links are missing': 'links',
  'You rewrite the guidance': 'guidance',
  'Write the advice on': 'guidance',
};
const kind =
  Object.entries(STARTS).find(([start]) => text.startsWith(start))?.[1] ??
  (args.some((one) => one === '--mcp-config' || one.startsWith('mcp_servers.memory='))
    ? 'filing'
    : 'other');
if (reader && kind === 'second_reader') {
  const [other_model, effort] = reader.split(' ');
  args[model_at] = other_model;
  args.splice(
    model_at + 1,
    0,
    ...(is_codex ? ['-c', `model_reasoning_effort="${effort}"`] : ['--effort', effort]),
  );
}
const model = args[model_at];
const began = Date.now();
const lines_of = (out) =>
  out.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
function read_claude(out) {
  const answer = lines_of(out).at(-1) ?? {};
  const { usage = {} } = answer;
  return {
    text: answer.result,
    failed: answer.is_error === true,
    dollars: answer.total_cost_usd ?? null,
    turns: answer.num_turns ?? null,
    input: usage.input_tokens ?? 0,
    from_cache: usage.cache_read_input_tokens ?? 0,
    to_cache: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
  };
}
/** Codex gives one line for each step, counts the cached part in its input, and names no cost. */
function read_codex(out) {
  const events = lines_of(out);
  const usage = events.findLast(({ type }) => type === 'turn.completed')?.usage;
  const from_cache = usage?.cached_input_tokens ?? 0;
  return {
    text: events.findLast(({ item }) => item?.type === 'agent_message')?.item.text,
    failed: usage === undefined,
    dollars: null,
    turns: null,
    input: (usage?.input_tokens ?? 0) - from_cache,
    from_cache,
    to_cache: 0,
    output: usage?.output_tokens ?? 0,
  };
}
const finish = (out, code) => {
  const { text: answer, ...counts } = is_codex ? read_codex(out) : read_claude(out);
  const failed = code !== 0 || counts.failed;
  const row = {
    at: new Date(began).toISOString(),
    kind,
    model,
    seconds: Math.round((Date.now() - began) / 1000),
    ...counts,
    failed,
  };
  appendFileSync(log, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  if ((kind === 'reading' || kind === 'writers') && !failed && typeof answer === 'string') {
    const line = { piece: readFileSync(piece, 'utf8'), kind, answer };
    appendFileSync(answers, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  }
  // Panels keeps that a page was stopped, but not all that the second reader got and said. With the
  // whole question, a later second reader can read the same page again.
  const page = /^Title: (".*")\nText: (".*")$/m.exec(text);
  if (kind === 'second_reader' && page && !failed && typeof answer === 'string') {
    const [title, words] = page.slice(1).map((one) => JSON.parse(one));
    const line = { piece: readFileSync(piece, 'utf8'), title, text: words, answer, question: text };
    appendFileSync(join(dirname(answers), 'second-reader.jsonl'), `${JSON.stringify(line)}\n`, {
      mode: 0o600,
    });
  }
  process.stdout.write(out);
  process.exitCode = code;
};
const child = spawn(real, args, { stdio: ['pipe', 'pipe', 'inherit'], env });
let out = '';
child.stdout.on('data', (part) => (out += part));
child.stdin.on('error', () => {});
child.stdin.end(text);
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('close', (code) => finish(out, code ?? 1));
