#!/usr/bin/env node
// Changes the old product name in names that only our code uses. GUIDE.md tells when and how to run it.
//   node code_names.mjs rename code|iphone [--root CHECKOUT]
//   node code_names.mjs check  code|iphone OLD_COMMIT [NEW_COMMIT] [--root CHECKOUT]
//   node code_names.mjs join   code|iphone RENAME_COMMIT [--root CHECKOUT]
// "join" brings an open branch over the rename commit of staging, without conflicts from the names.
// "code" is the server, the web app and the Mac app. "iphone" is the Swift code. names.json decides about each name.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name) => { const at = args.indexOf(name); return at < 0 ? null : args.splice(at, 2)[1]; };
const stop = (text) => { console.error(`STOPPED. ${text}`); process.exit(1); };
const root = resolve(option('--root') ?? '.');
const typescriptFolder = option('--typescript');
const [command, part, before, after] = args;
const PARTS = {
  code: { folders: ['server/', 'web/', 'desktop/'], types: ['.ts', '.js', '.mjs', '.cjs', '.svelte'] },
  iphone: { folders: ['ios/'], types: ['.swift'] },
};
if (!['rename', 'check', 'join'].includes(command) || !PARTS[part] || (command !== 'rename' && !before))
  stop('Use: code_names.mjs rename code|iphone, or: code_names.mjs check code|iphone OLD_COMMIT [NEW_COMMIT], or: code_names.mjs join code|iphone RENAME_COMMIT');

const list = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'names.json'), 'utf8'));
const CHANGE = new Map(Object.entries(list.change[part])), STAY = new Set(list.stay);
if (new Set(CHANGE.values()).size !== CHANGE.size) stop('names.json gives one new name to two old names.');
for (const name of CHANGE.keys()) if (STAY.has(name)) stop(`names.json has ${name} in "change" and in "stay".`);

const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] });
const inPart = (path) => PARTS[part].folders.some((f) => path.startsWith(f)) && PARTS[part].types.includes(extname(path)) && !list.folders_that_stay.some((f) => path.startsWith(f));

let ts;
if (part === 'code') {
  const from = typescriptFolder ? resolve(typescriptFolder) : join(root, 'server/node_modules/typescript');
  if (!existsSync(from)) stop('TypeScript is not installed. Run: scripts/dev npm --prefix server ci');
  ts = createRequire(import.meta.url)(from);
}

// ---- A file becomes pieces that cover each character: code, text (in quotes) or gap (spaces and comments).
const isOld = (word) => /panels/i.test(word);

function typescriptPieces(text, name) {
  const K = ts.SyntaxKind;
  const TEXT = new Set([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail, K.RegularExpressionLiteral, K.JsxText]);
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, /js$/.test(name) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  if (file.parseDiagnostics.length) stop(`${name} is not correct code. Repair it first: ${ts.flattenDiagnosticMessageText(file.parseDiagnostics[0].messageText, ' ')}`);
  const pieces = []; let at = 0;
  const walk = (node) => {
    if (node.kind >= K.FirstJSDocNode && node.kind <= K.LastJSDocNode) return;
    if (!ts.isToken(node) && node.getChildCount(file) > 0) { node.getChildren(file).forEach(walk); return; }
    const start = node.getStart(file, false);
    if (node.end <= start && node.kind !== K.EndOfFileToken) return;
    if (start > at) pieces.push({ kind: 'gap', value: text.slice(at, start), at });
    const p = node.parent, id = ts.isIdentifier(node) || ts.isPrivateIdentifier(node);
    const member = id && ts.isPropertyAccessExpression(p) && p.name === node;
    const field = ts.isIdentifier(node) && ((p.name === node && (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p)))
      || (ts.isBindingElement(p) && ts.isObjectBindingPattern(p.parent) && (p.propertyName ?? p.name) === node));
    pieces.push({ kind: TEXT.has(node.kind) ? 'text' : 'code', id, field, member, value: text.slice(start, node.end), at: start });
    at = Math.max(at, node.end);
  };
  walk(file);
  if (at < text.length) pieces.push({ kind: 'gap', value: text.slice(at), at });
  return pieces;
}

function sveltePieces(text, name) {
  const pieces = []; let at = 0;
  for (const m of text.matchAll(/(<script[^>]*>)([\s\S]*?)<\/script>/g)) {
    const start = m.index + m[1].length;
    pieces.push({ kind: 'markup', value: text.slice(at, start), at });
    for (const p of typescriptPieces(m[2], `${name}.ts`)) pieces.push({ ...p, at: p.at + start });
    at = start + m[2].length;
  }
  pieces.push({ kind: 'markup', value: text.slice(at), at });
  return pieces;
}

function swiftPieces(text, name) {
  const pieces = []; let i = 0, last = '';
  const add = (kind, start, more = {}) => { if (i > start) pieces.push({ kind, value: text.slice(start, i), at: start, ...more }); };
  const comment = () => {
    if (text.startsWith('//', i)) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; return; }
    let depth = 0;
    do {
      if (text.startsWith('/*', i)) { depth++; i += 2; } else if (text.startsWith('*/', i)) { depth--; i += 2; } else i++;
      if (i > text.length) stop(`${name} has a comment without an end.`);
    } while (depth);
  };
  const quoted = () => {
    const hashes = /^#*/.exec(text.slice(i, i + 8))[0], quote = text.startsWith('"""', i + hashes.length) ? '"""' : '"';
    let start = i; i += hashes.length + quote.length;
    for (;;) {
      if (i >= text.length || (quote === '"' && text[i] === '\n')) stop(`${name} has a text without an end near line ${text.slice(0, start).split('\n').length}.`);
      if (text.startsWith(quote + hashes, i)) { i += quote.length + hashes.length; add('text', start); return; }
      if (text.startsWith(`\\${hashes}(`, i)) { i += hashes.length + 2; add('text', start); code(true); start = i; } // the code inside \( )
      else if (text[i] === '\\' && !hashes) i += 2;
      else i++;
    }
  };
  const pattern = () => { // a search pattern between two slashes on one line
    const m = /^\/(?![ *\/\n])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^\/\\\n\[])+\//.exec(text.slice(i, i + 2000));
    if (!m || !/^$|[(,=:\[{!&|?~]$|\b(?:return|case|in)$/.test(last)) return false;
    const start = i; i += m[0].length; add('text', start); return true;
  };
  function code(inside) {
    let depth = 0;
    while (i < text.length) {
      const start = i, c = text[i];
      if (/\s/.test(c)) { while (i < text.length && /\s/.test(text[i])) i++; add('gap', start); continue; }
      if (text.startsWith('//', i) || text.startsWith('/*', i)) { comment(); add('gap', start); continue; }
      if (c === '"' || /^#+"/.test(text.slice(i, i + 6))) { quoted(); last = '"'; continue; }
      if (/^#+\//.test(text.slice(i, i + 6))) { const h = /^#+/.exec(text.slice(i))[0]; const end = text.indexOf(`/${h}`, i + h.length + 1); if (end < 0) stop(`${name} has a pattern without an end.`); i = end + 1 + h.length; add('text', start); last = '/'; continue; }
      if (c === '/' && pattern()) { last = '/'; continue; }
      if (/[\p{L}_$]/u.test(c)) { while (i < text.length && /[\p{L}\p{N}_$]/u.test(text[i])) i++; add('code', start, { id: true }); last = text.slice(start, i); continue; }
      if (inside && c === '(') depth++;
      if (inside && c === ')' && depth-- === 0) return;
      i++; add('code', start); last = c;
    }
  }
  code(false);
  return pieces;
}

function pieces(text, name) {
  const all = name.endsWith('.svelte') ? sveltePieces(text, name) : name.endsWith('.swift') ? swiftPieces(text, name) : typescriptPieces(text, name);
  if (all.map((p) => p.value).join('') !== text) stop(`The tool cannot read ${name} correctly. No file changed. Tell the person who keeps this tool.`);
  return all;
}

// ---- The rename of one file
const words = [...CHANGE.keys()].map((n) => n.replace(/[$#]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
const bareWords = [...CHANGE.keys()].filter((n) => !n.startsWith('#')).sort((a, b) => b.length - a.length).join('|');
const PRODUCT = /(?<![\w/.`"'-])Panels(?![\w/`-]|\.\w)/g;
const phrases = new RegExp(`(${list.phrases_that_stay.join('|')})`);
const inComment = (gap) => gap.split(phrases).map((t, i) => i % 2 ? t : t.replace(PRODUCT, 'Regular Staff').replace(new RegExp(`(?<![\\w$])(?:${bareWords})(?![\\w$])`, 'g'), (w) => CHANGE.get(w))).join('');
const inMarkup = (text) => text.replace(new RegExp(`(?<![\\w"'.$-])(?:${bareWords})(?![\\w"'$-])`, 'g'), (w) => CHANGE.get(w));
const unsure = [];
function renamed(text, name) {
  if (!isOld(text)) return text;
  return pieces(text, name).map((p) => {
    if (p.kind === 'gap') return inComment(p.value);
    if (p.kind === 'markup') return inMarkup(p.value);
    if (!p.id || !isOld(p.value) || STAY.has(p.value)) return p.value;
    const where = () => `${name}:${text.slice(0, p.at).split('\n').length}`;
    if (CHANGE.has(p.value)) {
      if (p.field) unsure.push(`${p.value} (${where()}) is now also a field of an object. A field can be saved or sent.`);
      return CHANGE.get(p.value);
    }
    if (/^PANELS_[A-Z0-9_]+$/.test(p.value) && (p.field || p.member)) return p.value; // a setting, as in process.env.REGULAR_STAFF_X
    unsure.push(`${p.value} (${where()}) is not in names.json.`);
    return p.value;
  }).join('');
}
function stopIfUnsure() {
  if (!unsure.length) return;
  const seen = new Map(); for (const line of unsure) { const key = line.replace(/ \(.*?\)/, ''); if (!seen.has(key)) seen.set(key, line); }
  stop(`No file changed. ${seen.size} name(s) need a decision:\n  ${[...seen.values()].join('\n  ')}\n` +
    'Does another program, an older version, a saved record or a file read this name? Then put it in "stay" in names.json.\n' +
    'Does only our code use it? Then put it in "change" with its new name. If a field has the name of a variable, write the field and the variable apart first.');
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isAncestor = (a, b) => { try { execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', a, b], { stdio: 'ignore' }); return true; } catch { return false; } };

function rename() {
  if (git('status', '--porcelain', '--untracked-files=no').trim()) stop('This checkout has changes that are not committed. Commit them first, so that the rename is one clean commit.');
  const files = git('ls-files', '-z').split('\0').filter((f) => f && inPart(f) && !lstatSync(join(root, f)).isSymbolicLink());
  const results = files.map((f) => { const text = readFileSync(join(root, f), 'utf8'); return [f, text, renamed(text, f)]; }).filter(([, a, b]) => a !== b);
  stopIfUnsure();
  for (const [f, , text] of results) writeFileSync(join(root, f), text);
  console.log(results.length ? `Changed ${plural(results.length, 'file')}. Commit them alone, then run the check.` : 'Nothing to change.');
  // A listed name in quotes or in another folder is not changed, so a person must look at it.
  let left = '';
  try { left = git('grep', '-nIP', `(?<![\\w$])(?:${bareWords})(?![\\w$]|\\.swift)`, '--', 'server', 'web', 'desktop', 'ios', 'tests', 'scripts', 'docs', '.github', ':!*code_names.mjs', ':!*names.json'); } catch { /* nothing found */ }
  if (left.trim()) console.log(`Look at these places. They still have a changed name, in quotes or in another folder:\n${left.trim().split('\n').map((l) => `  ${l.slice(0, 180)}`).join('\n')}`);
  return results.length;
}

function check(before, after) {
  const show = (commit, f) => commit ? git('show', `${commit}:${f}`) : readFileSync(join(root, f), 'utf8');
  const changes = git('diff', '--name-status', '--no-renames', before, ...(after ? [after] : [])).trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
  const bad = []; let texts = 0;
  // Without the parser: both sides are equal when each old name counts as its new name.
  const same = (t) => t.replace(new RegExp(`(?<![\\w$#])(?:${words})(?![\\w$])`, 'g'), (w) => CHANGE.get(w)).replace(/\bPanels\b/g, 'Regular Staff');
  for (const [status, f] of changes) {
    if (status !== 'M' || !inPart(f)) { bad.push(`${f}: this file must not change in this commit`); continue; }
    const a = show(before, f), b = show(after, f);
    if (same(a) !== same(b)) bad.push(`${f}: more than names changed`);
    const quotedTexts = (t) => pieces(t, f).filter((p) => p.kind === 'text').map((p) => p.value);
    const x = quotedTexts(a), y = quotedTexts(b); texts += x.length;
    if (x.length !== y.length || x.some((v, i) => v !== y[i])) bad.push(`${f}: a text in quotes changed: ${(x.find((v, i) => v !== y[i]) ?? '').slice(0, 80)}`);
    if (renamed(a, f) !== b) bad.push(`${f}: this is not the result of the script. Put changes by hand in another commit`);
  }
  // A file that the script had to change, and that did not change
  const changed = new Set(changes.map(([, f]) => f));
  let candidates = []; try { candidates = git('grep', '-lIi', 'panels', before).trim().split('\n').map((l) => l.slice(before.length + 1)); } catch { /* none */ }
  for (const f of candidates) if (inPart(f) && !changed.has(f)) { const a = show(before, f); if (renamed(a, f) !== a) bad.push(`${f}: the script changes this file, but the commit does not`); }
  stopIfUnsure();
  if (bad.length) stop(`${plural(bad.length, 'problem')}:\n  ${bad.slice(0, 40).join('\n  ')}`);
  console.log(`GOOD. ${plural(changed.size, 'file')} changed, only by the script. ${texts} texts in quotes are equal.`);
}

if (command === 'rename') rename();
else if (command === 'check') check(before, after);
else {
  const commit = git('rev-parse', '--verify', `${before}^{commit}`).trim(), parent = git('rev-parse', `${commit}^1`).trim();
  if (isAncestor(commit, 'HEAD')) stop('This branch already holds the rename commit. Only run "rename" for names that came later.');
  if (!isAncestor(parent, 'HEAD')) stop(`First merge the commit from before the rename, and repair its conflicts as usual: git merge ${parent}`);
  // "-s ours" throws away what the rename commit holds, so that commit must hold only what the script made.
  check(parent, commit);
  if (rename()) git('commit', '-qam', 'Use the new product name in names that only our code uses');
  git('merge', '-q', '-s', 'ours', '-m', 'Record the rename commit of staging as merged: this branch ran the same script', commit);
  console.log('Joined. Now merge staging (or the branch above yours) as usual, then run the type checks and tests.');
}
