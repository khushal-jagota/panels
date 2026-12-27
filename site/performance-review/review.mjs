// Your performance review, by your coding agents.
//
//   node review.mjs              counts your work together, and prints what your agent needs to write the words
//   node review.mjs story.json   checks those words, and makes the page
//
// It opens only these files of this computer, and it only reads them:
//   .claude/history.jsonl   .claude/projects/**/*.jsonl
//   .codex/history.jsonl    .codex/sessions/**/*.jsonl   .codex/archived_sessions/**/*.jsonl
// It never opens sign-in files, keys, settings or your projects. It has no code for the network.
// It writes two files beside itself: facts.json and the page. words.mjs holds the rules for the
// words and the check of each quote. story.html holds the finished animations.

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bare, can_show, count, faults_of, fill, has_only_plain_words, read_story, recipe, says_you_are_right, spread, telling_words, unit } from './words.mjs';

const HOME = homedir(), HERE = dirname(fileURLToPath(import.meta.url));
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || join(HOME, '.claude');
const CODEX = process.env.CODEX_HOME || join(HOME, '.codex');
const today = new Date(), YEAR = today.getFullYear() - (today.getMonth() === 0 ? 1 : 0); // In January, the year that ended.
const FROM = +new Date(YEAR, 0, 1), TO = +new Date(YEAR + 1, 0, 1), DAY = 86400000;
const PAGE = join(HERE, 'performance-review.html');

// ---------- 1. Read ----------

/** Each line of a file, in small pieces, so that a very large file fits in memory. */
function* lines(file) {
  const handle = openSync(file, 'r'), piece = Buffer.allocUnsafe(1 << 22);
  let rest = Buffer.alloc(0), size;
  while ((size = readSync(handle, piece)) > 0) {
    const all = Buffer.concat([rest, piece.subarray(0, size)]);
    let start = 0, end;
    while ((end = all.indexOf(10, start)) >= 0) { yield all.subarray(start, end); start = end + 1; }
    rest = all.subarray(start);
  }
  if (rest.length) yield rest;
  closeSync(handle);
}
const parse = (line) => { try { return JSON.parse(line.toString()); } catch { return {}; } };
const time_of = (line) => { const at = line.indexOf('"timestamp":"'); return at < 0 ? 0 : Date.parse(line.toString('latin1', at + 13, at + 37)) || 0; };
const in_year = (t) => t >= FROM && t < TO;
/** The records under a folder that changed since the year began. */
function records(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((one) => {
    const path = join(folder, one.name);
    return one.isDirectory() ? records(path) : one.name.endsWith('.jsonl') && statSync(path).mtimeMs >= FROM ? [path] : [];
  });
}

/** The time of the first line that has one. */
function start_of(file) {
  const handle = openSync(file, 'r');
  try {
    for (const size of [1 << 16, 1 << 22]) { const piece = Buffer.allocUnsafe(size), t = time_of(piece.subarray(0, readSync(handle, piece, 0, size, 0))); if (t) return t; }
    return Infinity;
  } finally { closeSync(handle); }
}
/** A chat starts before its copies. So in this order the first one is always the real one, and the names of the files change nothing. */
const oldest_first = (files) => files.map((file) => ({ file, t: start_of(file) })).sort((a, b) => a.t - b.t || (basename(a.file) < basename(b.file) ? -1 : 1)).map((one) => one.file);

const said = [];                 // What the person typed: { t, text, project, chat, agent }
const known = new Set();         // Chats whose words are already in a history file.
const seen = new Set();          // A copied chat repeats its old messages. Each one counts once.
const kept = new Set();          // Chats that still have the full record of the work.
// The work of each month: how often the agents did each kind of work and changed each file, what they read, and so on.
const months = Array.from({ length: 12 }, () => ({ kinds: {}, edits: {}, tokens: 0, again: 0 }));
const agreed_at = [], shifts = []; // Each “you are right” of an agent, and each shift, with its chat. The page takes only the chats in which the person typed.
let first = Infinity, now = months[0], run = null; // When the records of the work start, the month of the line that is read, and the shift.
const at_time = (t) => { first = Math.min(first, t); now = months[new Date(t).getMonth()]; };

const type_in = (agent, t, text, project, chat) => { if (in_year(t) && typeof text === 'string' && text.trim()) said.push({ t, text: text.trim(), project: project ?? '', chat, agent }); };
const did = (kind) => { now.kinds[kind] = (now.kinds[kind] ?? 0) + 1; };
const changed = (path) => { if (!/[\\/]\.(claude|codex)[\\/]|[\\/]te?mp[\\/]/.test(path)) now.edits[path] = (now.edits[path] ?? 0) + 1; };
const agrees = (t, chat, text) => { if (says_you_are_right(text)) agreed_at.push({ t, chat }); };
const length_of_shift = (one) => one.to - one.from - one.waited;
/** A shift starts with a message or an answer of the person. It ends with the next one, or when nothing happens for ten minutes.
 *  "perhaps": the agent asked for a tool, and the record does not say if it had to wait for a yes. That time does not count, and after a minute of it the shift ends. */
const works = (t, chat, by = 'agent') => {
  const quiet = run ? t - run.to : 0;
  if (by === 'person' || !run || quiet < 0 || quiet > (by === 'perhaps' ? 60000 : 600000)) shifts.push(run = { chat, from: t, to: t, waited: 0 });
  else { if (by === 'perhaps') run.waited += quiet; run.to = t; run.chat ??= chat; }
};
/** Who gave the yes to a tool of Claude Code. New records say it. In an old one, only the mode without questions is sure. */
const ASKS_PERSON = /^(AskUserQuestion|ExitPlanMode)$/;
function yes_from(line, asked, mode) {
  const at = line.indexOf('"tool_use_id":"'), id = at < 0 ? '' : line.toString('latin1', at + 15, line.indexOf(34, at + 15)), found = line.lastIndexOf('"permissionDecision":{');
  if (ASKS_PERSON.test(asked.get(id) ?? '')) return 'person';
  if (found >= 0) return /"source":"user/.test(line.toString('latin1', found, found + 400)) ? 'person' : 'agent';
  return mode === 'bypassPermissions' ? 'agent' : 'perhaps';
}
function command(text) {
  const first = text.replace(/^(?:cd \S+ *(?:&&|;) *|\w+=\S* +)*/, '');
  if (/\b(test|tests|pytest|jest|vitest|lint|tsc|typecheck)\b/.test(first)) did('testing');
  else if (/^(rg|grep|find|fd|ag)\b/.test(first)) did('searching');
  else if (/^(cat|head|tail|sed -n|nl|less|ls|bat)\b/.test(first)) did('reading');
  else if (/^git\b/.test(first)) did('git'); else if (/^(curl|wget)\b/.test(first)) did('web'); else did('commands');
}
const TOOLS = { Read: 'reading', Grep: 'searching', Glob: 'searching', LS: 'reading', Edit: 'writing', MultiEdit: 'writing', Write: 'writing', NotebookEdit: 'writing', WebFetch: 'web', WebSearch: 'web', Task: 'helpers', Agent: 'helpers', spawn_agent: 'helpers', apply_patch: 'writing', view_image: 'reading' };

function read_claude() {
  for (const line of existsSync(join(CLAUDE, 'history.jsonl')) ? lines(join(CLAUDE, 'history.jsonl')) : []) {
    const one = parse(line);
    type_in('Claude Code', one.timestamp, one.display, one.project, one.sessionId); known.add(one.sessionId);
  }
  for (const file of oldest_first(records(join(CLAUDE, 'projects')))) {
    const helper = /[\\/]subagents[\\/]|[\\/]agent-/.test(file), asked = new Map(); let mode = ''; run = null;
    for (const line of lines(file)) {
      const person = line.includes('"type":"user"');
      if ((!person && !line.includes('"type":"assistant"')) || line.includes('"type":"api-request')) continue;
      const t = time_of(line); if (!in_year(t)) continue;
      at_time(t);
      if (person && line.includes('"tool_result"')) { if (!helper) works(t, run?.chat, yes_from(line, asked, mode)); continue; }
      const one = parse(line), parts = one.message?.content ?? []; if (one.isSidechain && !helper) continue; if (!helper) kept.add(one.sessionId);
      if (one.type === 'user') {
        const text = typeof parts === 'string' ? parts : parts.filter((part) => part.type === 'text').map((part) => part.text).join(' ');
        if (helper) continue; mode = one.permissionMode ?? mode; if (one.isMeta) continue; works(t, one.sessionId, 'person');
        const typed = !/^sdk|^panels/.test(one.entrypoint ?? '') && !/sdk|system/.test(one.promptSource ?? '') && !/^\s*[<[]/.test(text);
        if (typed && !known.has(one.sessionId) && !seen.has(one.uuid)) { seen.add(one.uuid); type_in('Claude Code', t, text, one.cwd, one.sessionId); }
      } else if (one.type === 'assistant') {
        if (!helper) works(t, one.sessionId);
        const use = one.message.usage, id = one.message.id;
        if (use && !seen.has(id)) { seen.add(id); const old = use.cache_read_input_tokens ?? 0; now.tokens += old + (use.input_tokens ?? 0) + (use.cache_creation_input_tokens ?? 0); now.again += old; }
        for (const part of parts) {
          if (part.type === 'tool_use') asked.set(part.id, part.name);
          const said = `${one.message.id ?? one.uuid} ${part.text?.length}`; if (part.type === 'text' && !helper && !seen.has(said)) { seen.add(said); agrees(t, one.sessionId, part.text); }
          if (part.type !== 'tool_use' || seen.has(part.id)) continue; seen.add(part.id);
          if (part.name === 'Bash') command(String(part.input?.command ?? '')); else did(TOOLS[part.name] ?? 'other');
          if (TOOLS[part.name] === 'writing') changed(String(part.input?.file_path ?? ''));
        }
      }
    }
  }
}

function read_codex() {
  const typed_in = new Map(), past = [];
  for (const line of existsSync(join(CODEX, 'history.jsonl')) ? lines(join(CODEX, 'history.jsonl')) : []) { const one = parse(line); past.push(one); known.add(one.session_id); }
  for (const file of oldest_first([...records(join(CODEX, 'sessions')), ...records(join(CODEX, 'archived_sessions'))])) {
    let chat = '', project = '', by_person = false, helper = false, can_ask = true, last = ''; run = null; // The last call decides if the time after it can be a wait.
    for (const line of lines(file)) {
      if (!/"(session_meta|turn_context|user_message|UserMessage|token_count|assistant|\w+_call|patch_apply_end|FileChange)"/.test(line.toString('latin1', 0, 700))) continue;
      const t = time_of(line), one = parse(line), what = one.payload ?? {}, item = what.item ?? {};
      if (one.type === 'session_meta') {
        if (chat) continue; // A copied chat holds the first lines of the old one too.
        chat = what.id; project = what.cwd; typed_in.set(chat, project); helper = !!what.source && typeof what.source === 'object'; by_person = /^(cli|vscode)$/.test(what.source ?? 'cli') && what.originator !== 'panels'; continue;
      }
      if (one.type === 'turn_context') { can_ask = what.approval_policy !== 'never'; continue; }
      if (!in_year(t)) continue; at_time(t); kept.add(chat);
      const by = /request_user_input/.test(last) ? 'person' : last && can_ask ? 'perhaps' : 'agent'; last = /_call$/.test(what.type ?? '') ? what.name ?? what.type : '';
      const typed = what.type === 'user_message' || item.type === 'UserMessage';
      if (helper && (typed || what.type === 'message')) { works(t, chat, typed ? 'person' : by); continue; } // It speaks with another agent, or copies the chat.
      const copy = `${what.type} ${what.call_id ?? what.id ?? one.timestamp}`; // A copied chat has new times and the old ids.
      if (seen.has(copy)) continue; seen.add(copy);
      if (typed) {
        works(t, chat, 'person'); const text = (what.message ?? (item.content ?? []).map((part) => part.text ?? '').join(' ')).split('## My request for Codex:').at(-1);
        if (by_person && !known.has(chat) && !/^\s*[<[]/.test(text)) type_in('Codex', t, text, project, chat);
        continue;
      }
      works(t, chat, by);
      if (what.type === 'token_count') { const use = what.info?.last_token_usage; if (use) { now.tokens += use.input_tokens ?? 0; now.again += use.cached_input_tokens ?? 0; } }
      else if (what.type === 'message') agrees(t, chat, (what.content ?? []).map((part) => part.text ?? '').join(' '));
      else if (what.type === 'patch_apply_end' || item.type === 'FileChange') for (const path of Object.keys(what.changes ?? item.changes ?? {})) changed(path);
      else if (what.type === 'web_search_call') did('web');
      else if (/_call$/.test(what.type ?? '')) {
        const input = String(what.input ?? what.arguments ?? JSON.stringify(what.action ?? {})), asked = parse(input).command ?? parse(input).cmd;
        if (TOOLS[what.name]) did(TOOLS[what.name]);
        else if (/^(shell|exec_command|shell_command|exec)$/.test(what.name ?? 'shell')) {
          for (const text of asked ? [[asked].flat().at(-1)] : [...input.matchAll(/\bcmd:\s*["'`]([^"'`]{1,200})/g)].map((found) => found[1])) command(String(text));
          if (input.includes('*** Begin Patch')) did('writing');
        } else if (!/^(wait|sleep|write_stdin|list_agents|update_plan)/.test(what.name)) did('other');
      }
    }
  }
  for (const one of past) type_in('Codex', one.ts * 1000, one.text, typed_in.get(one.session_id), one.session_id);
}

// ---------- 2. Count ----------

const date = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const short = (t) => date(t).replace(/([A-Z][a-z]{2})[a-z]+/, '$1'), short_name = (name) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);
const POLITE = new Set('claude codex doesn dont maybe please pull push screen side thank thanks tried went'.split(' ')); // Words to an agent that name no subject.
const JOBS = { reading: 'read files', searching: 'searched', writing: 'changed files', commands: 'ran commands', testing: 'ran tests', git: 'used git', web: 'looked on the web', helpers: 'called a helper' };
const who = (job) => ({ job, name: JOBS[job] }); // The page gives each job a character, by chance and by the habits of the person.
const number_of = (text) => [...text].reduce((all, letter) => Math.imul(all ^ letter.codePointAt(0), 16777619) >>> 0, 2166136261);

/** Claude Code deletes its records of the work after 30 days, but keeps the list of what you typed.
 *  So the page covers the time from which nine in ten messages still have their record: a year, some months, or December. */
function covered() {
  const typed = said.filter((one) => one.chat && known.has(one.chat) && !one.text.startsWith('/')); let from = first, lost = 0;
  if (typed.some((one) => !kept.has(one.chat))) {
    from = TO; for (let i = typed.length - 1; i >= 0; i--) { if (!kept.has(typed[i].chat)) lost++; if (lost <= (typed.length - i) * 0.1) from = typed[i].t; }
    from = Math.max(from, first === Infinity ? 0 : first);
  }
  const day = new Date(Math.min(from, TO - 1)), month = Math.min(11, day.getMonth() + (day.getDate() > 15 ? 1 : 0)); // A last bit of November is not a month.
  return { month, from: Math.max(from === TO ? 0 : from, +new Date(YEAR, month, 1)), name: month === 0 ? String(YEAR) : month === 11 ? 'December' : `${short(+new Date(YEAR, month, 1)).slice(2)} to Dec` };
}

function review_facts() {
  said.sort((a, b) => a.t - b.t);
  const time = covered(), work_of = months.slice(time.month), sum = (pick) => work_of.reduce((all, one) => all + pick(one), 0);
  const merge = (pick) => work_of.reduce((all, one) => { for (const [key, n] of Object.entries(pick(one))) all[key] = (all[key] ?? 0) + n; return all; }, {});
  const kinds = merge((one) => one.kinds), edits = merge((one) => one.edits), tokens = sum((one) => one.tokens), again = sum((one) => one.again);
  // The page compares the person with the agents, so both sides come from the same chats: the person typed there, and the record of the work is still there.
  const typed_there = new Set(said.filter((one) => one.t >= time.from && kept.has(one.chat)).map((one) => one.chat)), together = (one) => typed_there.has(one.chat) && (one.t ?? one.from) >= time.from;
  const agreed = agreed_at.filter(together).length, shift = shifts.filter(together).sort((a, b) => length_of_shift(b) - length_of_shift(a) || a.from - b.from)[0] ?? { from: 0, to: 0, waited: 0 };
  let facts = []; const add = (id, scene, tile, says, values, draws, more = {}) => facts.push({ id, scenes: [scene], tile, says, values, draws, ...more });
  const place = (one) => (one.project && one.project !== HOME ? basename(one.project.replace(/[\\/]+$/, '')) : '');
  const names = [...new Set(said.map(place))].filter((name) => name.length > 2).map((name) => name.toLowerCase());
  const small = new Set(said.flatMap((one) => one.text.match(/(?<![\p{L}])\p{Ll}[\p{L}'’]*/gu) ?? []));
  /** A quote is short, and each of its words is on the list of plain work words in words.mjs. It holds no name of a project, and no word that looks like a name. */
  const can_quote = (text) => text.length <= 90 && can_show(text) && has_only_plain_words(text) && /^[\p{L}\p{N} ,.'’?:;()-]+$/u.test(text) && !/\w\.\w/.test(text)
    && !names.some((name) => text.toLowerCase().includes(name) || bare(text).includes(name.replace(/[-_.]/g, ' ')))
    && (text.match(/\p{Lu}[\p{L}'’]*/gu) ?? []).every((word, i) => /^I(['’]\w+)?$/.test(word) || (text.startsWith(word) && !i && small.has(word.toLowerCase())));
  const clean = (one) => ({ ...one, text: one.text.replace(/\s+/g, ' ') });

  /** The facts from what the person typed since a day. */
  function from_words(since) {
  facts = []; const typed = said.filter((one) => one.t >= since);
  const own = typed.filter((one) => !one.text.startsWith('/')).map(clean), quotes = own.filter((one) => can_quote(one.text));
  const english = own.filter((one) => /\b(the|is|it|and|to|this|that|yes|ok|please|not|why|do)\b/i.test(one.text)).length > own.length * 0.35;
  const sentences = english ? quotes.filter((one) => one.text.length >= 10 && one.text.split(' ').length >= 3) : []; // The list of private words is English.

  const whole = {};
  for (const { text } of quotes) { const key = bare(text); if (key && key.length <= 32) whole[key] = (whole[key] ?? 0) + 1; }
  const top = Object.entries(whole).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (top.length === 5 && top[4][1] > 1) add('top_five', 'hits', [count(top[0][1]), `times “${top[0][0]}”`],
    `The five messages that the User sent most, each one the whole message: ${top.map(([word, n]) => `“${word}” ${count(n)} times`).join(', ')}.`,
    Object.fromEntries(top.flatMap(([word, n], i) => [[`word${i + 1}`, word], [`count${i + 1}`, count(n)]])), { rows: top.map(([word, n]) => ({ word, count: count(n) })) });

  const with_word = (rule) => own.filter((one) => rule.test(one.text)).length;
  const why = with_word(/^\W*why\b/i), forgot = typed.filter((one) => /^\/(clear|new)\b/.test(one.text)).length, undone = with_word(/\b(undo|revert|roll (it )?back|go back|(put|change) (it|that|this) back)\b/i);
  if (forgot >= 5) add('forget', 'pile', [count(forgot), 'times “/clear”'], `The User typed “/clear” or “/new” ${forgot} times. Each time the staff forgot the whole conversation and started from nothing.`, { times: unit(forgot, 'time') }, { n: forgot, mark: '/clear' });
  if (why >= 5) add('why', 'pile', [count(why), 'times “why”'], `${count(why)} of the User's messages start with “why”.`, { messages: unit(why, 'message') }, { n: why, mark: 'why' });
  const please = with_word(/\b(please|pls)\b/i), thanks = with_word(/\b(thanks|thank you|thx)\b/i);
  if (please >= 10 && please > thanks * 1.5) add('please', 'towers', [`${count(please)} to ${count(thanks)}`, '“please” to “thanks”'], `The User wrote “please” in ${count(please)} messages, and “thanks” or “thank you” in ${count(thanks) || 'none'}.`,
    { please: unit(please, 'message'), thanks: thanks ? unit(thanks, 'message') : 'none' }, { a: please, b: thanks, labels: ['please', 'thanks'] });

  // One thing that the person wrote about again and again within ten days.
  const topics = new Map();
  for (const one of sentences) if (one.text.length <= 58) for (const word of new Set(telling_words(one.text))) if (!POLITE.has(word) && !/'|\d/.test(word)) topics.set(word, [...(topics.get(word) ?? []), one]);
  const topic = [...topics].map(([word, all]) => all.reduce((best, first) => {
    const near = all.filter((one) => one.t >= first.t && one.t < first.t + 10 * DAY), texts = [...new Set(near.map((one) => one.text))];
    return texts.length > best.texts.length ? { word, texts, near, rare: texts.length ** 2 / all.length } : best; // A word of these days, not of every day.
  }, { word, texts: [], near: [], rare: 0 })).filter((one) => one.texts.length >= 4).sort((a, b) => b.rare - a.rare || b.word.length - a.word.length)[0];
  if (topic) add('same_thing', 'sign', [count(topic.near.length), `messages on “${topic.word}”`],
    `Between ${date(topic.near[0].t)} and ${date(topic.near.at(-1).t)} the User wrote ${topic.near.length} short messages about the same thing, “${topic.word}”.`,
    { thing: topic.word, messages: unit(topic.near.length, 'message'), first_day: date(topic.near[0].t), last_day: date(topic.near.at(-1).t) }, { titles: spread(topic.texts, 7) },
    { cast: who('commands'), heard: spread(topic.near.filter((one, i, all) => all.findIndex((x) => x.text === one.text) === i), 9).map((one) => `${date(one.t)}: “${one.text}”`) });

  // Projects and chats.
  const group = (list) => list.filter(place).reduce((all, one) => all.set(place(one), [...(all.get(place(one)) ?? []), one]), new Map()), homes = group(own);
  const pause = [...group(said.filter((one) => !one.text.startsWith('/')).map(clean))].flatMap(([name, all]) => all.slice(1).map((one, i) => ({ name, one, days: Math.floor((one.t - all[i].t) / DAY), left: all[i].t }))).filter((one) => one.one.t >= since).sort((a, b) => b.days - a.days)[0];
  if (pause?.days >= 7) add('came_back', 'calendar', [unit(pause.days, 'day'), 'one project waited'],
    `The longest time that the User left a project alone and then came back: {came_back.project} waited ${pause.days} days, from ${date(pause.left)} to ${date(pause.one.t)}.${sentences.some((one) => one.t === pause.one.t && one.text === pause.one.text) ? ` The User came back with the words “${pause.one.text}”.` : ''}`,
    { days: unit(pause.days, 'day'), project: short_name(pause.name), left: date(pause.left), back: date(pause.one.t) }, { n: pause.days }, { hidden: { project: 'one project' }, cast: who('git') });
  const one_day = [...homes.values()].filter((all) => new Set(all.map((one) => date(one.t))).size === 1 && all.at(-1).t < TO - 14 * DAY && all.at(-1).t < Date.now() - 14 * DAY).length;
  if (homes.size >= 6 && one_day >= 3) add('one_day', 'grid', [count(one_day), 'projects got one day'], `The User worked on ${homes.size} projects. ${one_day} of them got messages on one single day, and none after it.`, { all: unit(homes.size, 'project'), once: unit(one_day, 'project') }, { all: homes.size, some: one_day }, { cast: who('searching') });
  const chats = {}; for (const one of own) chats[one.chat] = (chats[one.chat] ?? 0) + 1;
  const all_chats = Object.keys(chats).length, lonely = Object.values(chats).filter((n) => n === 1).length;
  if (all_chats >= 8 && lonely >= 3) add('one_message', 'grid', [count(lonely), 'chats with one message'], `The User started ${count(all_chats)} conversations. ${count(lonely)} of them got one message, and the User never wrote there again.`, { all: unit(all_chats, 'conversation'), once: unit(lonely, 'conversation') }, { all: Math.min(all_chats, 600), some: Math.round((lonely * Math.min(all_chats, 600)) / all_chats) }, { cast: who('searching') });

  if (undone >= 5) add('undo', 'papers', [count(undone), 'times “put it back”'], `In ${undone} messages the User asked the staff to undo or put back something.`, { messages: unit(undone, 'message') }, { n: undone }, { cast: who('writing') });
  const right = own.filter((one) => typed_there.has(one.chat) && says_you_are_right(one.text)).length;
  return { facts, own, sentences, right, habits: { polite: (please + thanks) / own.length / 0.2, forgets: forgot / all_chats / 0.4, asks: why / own.length / 0.06, many_projects: homes.size / 8, one_thing: (topic?.near.length ?? 0) / 9, short: own.filter((one) => one.text.split(' ').length < 3).length / own.length / 0.5 } };
  }
  // First the time that the page covers. A fact that is too small there can come from the older messages, and then the page says so.
  const { own, sentences, right, habits, facts: near } = from_words(time.from), start = Math.max(time.from, Math.min(said[0]?.t ?? Infinity, first)), older = said[0]?.t < time.from - 7 * DAY;
  const long = older ? from_words(said[0].t).facts.filter((fact) => !near.some((one) => one.id === fact.id)).slice(0, near.length >= 4 ? 2 : 4) : [];
  for (const fact of long) Object.assign(fact, { longer: true, says: `${fact.says} This one covers a longer time, since ${date(said[0].t)}. The page adds that by itself.` });
  facts = [...near, ...long];

  // How the agents worked.
  const work = { window: 'work' }, file = Object.entries(edits).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  if (file?.[1] >= 8) add('one_file', 'papers', [`${count(file[1])} times`, 'one file changed'], `The file that the staff changed the most: {one_file.file}, ${count(file[1])} times.`, { file: short_name(basename(file[0].replaceAll('\\', '/'))), times: unit(file[1], 'time') }, { n: file[1] }, { ...work, hidden: { file: 'one file' }, cast: who('writing') });
  if (facts.some((one) => one.id === 'one_file')) facts = facts.filter((one) => one.id !== 'undo'); // Both have the same picture.
  const reading = (tokens * 0.75) / 250 / 60 / 24;
  if (reading >= 2) {
    const felt = reading >= 730 ? `${count(reading / 365.25)} years` : `${count(reading)} days`, size = tokens >= 1e9 ? `${(tokens / 1e9).toFixed(1)} billion` : `${count(tokens / 1e6)} million`, share = `${Math.round((100 * again) / tokens)}%`;
    add('reading', 'shelf', [felt, 'of reading'], `The staff read ${size} tokens. One person who reads day and night, and never stops, needs ${felt} for that. ${share} of it they had read before.`, { tokens: size, felt, again: share }, { plate: felt.split(' ')[0], under: felt.split(' ')[1] }, { ...work, cast: who('reading') });
  }
  const minutes = Math.round(length_of_shift(shift) / 60000), length = [[Math.floor(minutes / 60), 'hour'], [minutes % 60, 'minute']].filter(([n]) => n).map(([n, word]) => unit(n, word)).join(' ');
  if (minutes >= 20) add('longest_shift', 'clock', [length.replace(/ hours?/, 'h').replace(/ minutes?/, 'm'), 'longest shift'], `The longest time that one of the staff worked on, without a word from the User: ${length}, on ${date(shift.from)}. The time that it waited for the User does not count.`, { length, day: date(shift.from) }, { hours: minutes / 60 }, { ...work, cast: who('commands') });
  if (agreed >= 2) add('you_are_right', 'towers', [`${count(agreed)} to ${count(right)}`, '“you are right”'], `The staff told the User “you are right” in ${count(agreed)} messages. The User told them in ${count(right) === '0' ? 'none' : count(right)}.`, { staff: unit(agreed, 'message'), user: right ? unit(right, 'message') : 'none' }, { a: agreed, b: right, labels: ['us', 'you'] }, { ...work, cast: who('testing'), must: agreed >= 6 });
  if (agreed >= 6) facts = facts.filter((one) => one.id !== 'please'); // It has the same picture, and this one always has a place.
  const ranks = Object.keys(JOBS).filter((kind) => kinds[kind]).sort((a, b) => kinds[b] - kinds[a]);
  if (ranks.length >= 3 && kinds[ranks[0]] >= 30) add('busiest', 'spotlight', [count(kinds[ranks[0]]), `times we ${JOBS[ranks[0]]}`], `What the staff did, and how often: ${ranks.slice(0, 5).map((kind) => `${JOBS[kind]} ${count(kinds[kind])} times`).join(', ')}. The light finds the one who ${JOBS[ranks[0]]}.`,
    Object.fromEntries(ranks.slice(0, 5).map((kind) => [kind, unit(kinds[kind], 'time')])), { cast: ranks.slice(0, 5).map(who) }, { ...work, cast: who(ranks[0]) });

  const order = [...ranks, ...Object.keys(JOBS).filter((kind) => !ranks.includes(kind))];
  Object.assign(habits, { reads: reading / 150, leaves_alone: minutes / 240, is_right: agreed / own.length / 0.35 });
  // The oldest message stays in the history, so the same person gets the same characters again.
  const casting = { seed: number_of(`${said[0]?.chat} ${time.name} ${YEAR}`), habits: Object.keys(habits).sort((a, b) => habits[b] - habits[a]).slice(0, 2), jobs: order };
  return {
    month: `${YEAR}-12`, name: time.name, staff: [], casting, facts, titles: [], said: spread([...new Set(sentences.map((one) => one.text))], 60),
    span: `${short(start)} to ${short(Math.min(TO - 1, Date.now()))}`, late_start: start > +new Date(YEAR, time.month, 1) + 7 * DAY ? short(start) : '', older: older ? date(said[0].t) : '',
    numbers: [{ label: 'messages from you', value: count(own.length) }], projects: names,
  };
}

// ---------- 3. Two steps ----------

const setting = (facts) => ({
  title: (name) => `Your ${name}: your performance review, by your agents`,
  staff: `The User works with coding agents. They are the staff, and this is the performance review of the User. The page covers ${facts.span}.${/^\d/.test(facts.name) ? '' : ' It does not cover the year, so do not write “year”.'}`,
  scenes: { sign: 'a hanging sign turns over, once for each message, in order.', grid: 'one square for each. The ones that count turn a bright color.', spotlight: 'one character for each kind of work, in a row. A light finds the busiest.', papers: 'versions go up on a wall and fall down, until one stays.' },
});

if (!process.argv[2]) {
  const size = [join(CLAUDE, 'projects'), join(CODEX, 'sessions')].flatMap(records).reduce((sum, file) => sum + statSync(file).size, 0) / 1e9;
  if (size > 2) console.error(`Reading ${size.toFixed(0)} GB of records. This takes a few minutes.`);
  read_claude(); read_codex();
  const facts = review_facts();
  if (facts.facts.length < 4) { console.log(`There is not enough of ${facts.name} on this computer for a good story yet: ${said.length} messages. Tell the person that, and stop.`); process.exit(); }
  writeFileSync(join(HERE, 'facts.json'), JSON.stringify(facts, null, 1));
  const see = { darwin: 'open', win32: 'start' }[process.platform] ?? 'xdg-open';
  console.log(`${recipe(facts, { faults: [] }, setting(facts))}
# How to finish
You have all that you need. Do not read or search other files. Use each scene at most once, and at most three lines on a screen.${facts.facts.some((fact) => fact.must) ? ' The fact you_are_right must be one of the screens.' : ''}
Judge each line of the User before you quote it, because the page is made to be shown to strangers. Leave it out if a stranger can learn from it anything about the life, the health, the money or the people of the User. If you are not sure, leave it out.
Before you write, read your draft once as a sharp editor who sees it for the first time. Throw out what does not surprise.
Then use one command: write the JSON object to ${join(HERE, 'story.json')}, run \`node "${join(HERE, 'review.mjs')}" "${join(HERE, 'story.json')}"\`, and if it says that the page is ready, open it with \`${see} "${PAGE}"\`.
If the check finds faults, change only what it names, and run it again.
At the end tell the User where the page is, in one or two sentences. Do not retell the story.`);
} else {
  const facts = JSON.parse(readFileSync(join(HERE, 'facts.json'), 'utf8')), story = read_story(readFileSync(process.argv[2], 'utf8'));
  const wrong = faults_of(story, facts).map((fault) => fault.says), scenes = (story.screens ?? []).map((one) => one.scene), words = JSON.stringify(story).toLowerCase();
  for (const scene of new Set(scenes.filter((one, i) => scenes.indexOf(one) !== i))) wrong.push(`Two screens have the scene ${scene}. Take another fact for one of them.`);
  for (const fact of facts.facts) if (fact.must && !(story.screens ?? []).some((one) => one.fact === fact.id)) wrong.push(`The screen ${fact.id} is missing. Take it in, in the place of another one.`);
  for (const screen of story.screens ?? []) if (screen.lines?.length > 3) wrong.push(`${screen.fact} has more than three lines.`);
  for (const name of [...facts.projects, ...facts.facts.flatMap((fact) => Object.keys(fact.hidden ?? {}).map((key) => fact.values[key].toLowerCase()))]) if (new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(words)) wrong.push(`The words name a project or a file of the User. Take the name out: ${name}`);
  const of = (id) => facts.facts.find((fact) => fact.id === id), plain = (text) => text.replace(/[“"][^”"]*[”"]/g, '');
  if (!/^\d/.test(facts.name) && /\byears?\b/i.test(plain([story.opening, story.ending, JSON.stringify(story.type).replaceAll('"', ' '), ...(story.screens ?? []).flatMap((one) => [...(one.lines ?? []).map((line) => line.text), ...(one.remarks ?? [])])].join(' ').replace(/\{[^}]*\}/g, '')))) wrong.push(`The page covers ${facts.span}. Do not write “year”.`);
  for (const fact of facts.facts) if (fact.longer && [story.opening, story.ending, JSON.stringify(story.type)].join(' ').includes(`{${fact.id}.`)) wrong.push(`${fact.id} covers a longer time than ${facts.name}. Use it only on its own screen.`);
  if (wrong.length) { console.log(`The check found faults:\n- ${wrong.join('\n- ')}`); process.exit(1); }

  // A private name becomes [[0]]. The page shows the name, and a shared picture says "one project".
  const names = [], cover = facts.facts.map((fact) => ({ ...fact, values: { ...fact.values, ...Object.fromEntries(Object.entries(fact.hidden ?? {}).map(([key, shared]) => [key, `[[${names.push([fact.values[key], shared]) - 1}]]`])) } }));
  const say = (text) => fill(text, { facts: cover });
  // The shared picture has room for six numbers, and a fact that must be there keeps its place.
  const tiled = story.screens.filter((one) => one.scene !== 'hits' && !of(one.fact).longer); while (tiled.length > 5) tiled.splice(tiled.findLastIndex((one) => !of(one.fact).must), 1);
  const page = {
    month: facts.month, name: facts.name, names, staff: [], casting: facts.casting, opening: say(story.opening), ending: say(story.ending),
    words: { kicker: `Your performance review, ${facts.span}. Reviewer: the {lead}`, word: 'performance-review', credit: 'Reviewed by the {lead}', title: 'Your performance review', address: 'regularstaff.com/review', call: 'Get yours. You only need Claude Code or Codex.' }, last: facts.late_start ? `Your ${facts.name}, since ${facts.late_start}` : '',
    screens: story.screens.map((one) => ({ fact: one.fact, scene: one.scene, draws: of(one.fact).draws, lead: of(one.fact).cast ?? null, remarks: one.remarks?.map(say),
      lines: [...one.lines.map((line) => ({ size: line.size, text: say(line.text) })), ...(of(one.fact).longer ? [{ size: 'note', text: `Since ${facts.older}.` }] : [])] })),
    type: { name: say(story.type.name), because: story.type.because.map(say), turn: say(story.type.turn) },
    tiles: [[facts.numbers[0].value, facts.numbers[0].label], ...tiled.map((one) => of(one.fact).tile)],
  };
  writeFileSync(PAGE, readFileSync(join(HERE, 'story.html'), 'utf8').replace('"YOUR YEAR"', () => JSON.stringify(page).replaceAll('<', '\\u003c')));
  console.log(`The page is ready: ${PAGE}`);
}
