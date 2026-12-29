// What the records say about the work: pull requests, how many agents worked at once, the longest run, the files.
// It counts less if it is not sure, so each number is “at least”.

import { has_secret, is_unsure, strange_name } from './secrets.mjs';

const GAP = 3 * 60_000; // Two lines of one agent that are closer than this are one piece of work.
const WAIT = 15 * 60_000; // In one run, an agent can wait this long for a command.

export function work_counter() {
  const pieces = new Map(); // Start of a piece of work: its end. A copied chat repeats the same start, so it counts once.
  const merged = [], files = new Map(), marks = [], asked = new Map(), commits = new Map();
  const runs = [];
  /** One of these for each file of a chat. */
  const chat = () => {
    let from = 0, last = 0, began = 0, ran = 0;
    const close = () => { if (last > from && !(pieces.get(from) >= last)) pieces.set(from, last); };
    const stop = () => { if (began && ran > began) runs.push([began, ran]); };
    return {
      line(t, is_person) {
        if (is_person) { close(); stop(); from = last = began = ran = t; return; }
        if (!from || t - last > GAP) { close(); from = t; }
        if (!began || t - ran > WAIT) { stop(); began = t; }
        last = Math.max(last, t); ran = Math.max(ran, t);
      },
      end() { close(); stop(); },
    };
  };
  const command = (id, t, text, project) => {
    for (const [, before, number, after] of text.matchAll(/((?:[^\n;&|]|\\\n)*)\bgh pr merge\s+(?:-{1,2}[\w-]+(?:[= ][\w./-]+)?\s+)*?(?:https?:\/\/\S+\/pull\/)?#?(\d+)([^\n;&|]*)/g)) {
      const repo = /(?:-R|--repo)[= ]\s*["']?([\w.-]+\/[\w.-]+)/.exec(before + after)?.[1] ?? /github\.com\/([\w.-]+\/[\w.-]+)\/pull/.exec(text)?.[1] ?? '';
      asked.set(id, [...(asked.get(id) ?? []), { repo, number, t, project }]);
    }
    for (const [, repo, number] of text.matchAll(/repos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)\/merge\b/g)) if (/PUT/.test(text)) asked.set(id, [...(asked.get(id) ?? []), { repo, number, t, project }]);
    if (/\bgit\b[^\n;&|]*\bcommit\b/.test(text)) { const one = commits.get(project) ?? { n: 0, first: t }; one.n++; commits.set(project, one); }
    const mark = /\b(git init|gh repo create|git tag (?:-\S+ )*v?\d[\w.-]*|npm publish|(?:vercel|netlify|wrangler|fly|firebase|railway|eas)\b[^\n;&|]{0,30}\b(?:deploy|publish|submit|--prod)|gh release create|altool|twine upload|cargo publish|gh repo rename)\b[^\n;&|"']{0,60}/.exec(text);
    if (mark && !(/tag/.test(mark[0]) && strange_name(mark[0])) && marks.length < 4000 && !has_secret(text) && !is_unsure(mark[0])) marks.push({ t, project, text: mark[0].trim() });
  };
  const result = (id, text, is_error) => {
    const all = asked.get(id); if (!all) return; asked.delete(id);
    if (is_error || /not mergeable|merge conflict|GraphQL:|HTTP 4\d\d|HTTP 5\d\d|required status|failed to|is not mergeable|exit code [1-9]|"exit_code":[1-9]|Exit code [1-9]|no pull requests? found|base branch policy/i.test(text)) return;
    merged.push(...all);
  };
  return {
    chat, command, result,
    file(path, t, project) { if (strange_name(path.split(/[\\/]/).slice(-2).join('/'))) return; const one = files.get(path) ?? { n: 0, days: new Set(), project, first: t, last: t }; one.n++; one.days.add(new Date(t).toDateString()); one.first = Math.min(one.first, t); one.last = Math.max(one.last, t); files.set(path, one); },
    /** All that the records show. */
    found() {
      const steps = [...pieces].flatMap(([from, to]) => [[from, 1], [to, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]); let now = 0, most = 0, most_at = 0;
      for (const [t, by] of steps) if ((now += by) > most) [most, most_at] = [now, t];
      const [long] = runs.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
      // One pull request can come twice: a copied chat, a second try, or another folder of the same project. The same number counts again only for another project, and on another day if a command does not name its project.
      const prs = []; for (const one of merged.sort((a, b) => a.t - b.t)) if (!prs.some((old) => old.number === one.number && (old.repo && one.repo ? old.repo === one.repo : old.project === one.project || Math.abs(old.t - one.t) < 86_400_000))) prs.push(one);
      return { most, most_at, long, prs, files, marks, commits };
    },
  };
}
