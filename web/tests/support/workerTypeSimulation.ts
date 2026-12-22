import { PlannerFetchError } from "../../src/lib/api";
import { applyChange, same, stageOf, partOf, type WorkflowChange } from "../../src/lib/settings/workflowEdits";
import { diff, drop, insert, listOf, partAt, setFields, shift, undoPatch, applyPatch, type StageProposal } from "../../src/lib/settings/proposalEdits";
import { proposalOf } from "../../src/lib/settings/workflowEdits";
import { WorkflowSaves, proposalNote, type Edit } from "../../src/lib/settings/workflowSaves.svelte";
import type { WorkerTypeRecord } from "../../src/lib/types";

/* A random person on the page of a Worker type: they type, choose, add, remove, undo and leave, while
   somebody else saves too and the net loses answers. `run` drives the real line of saves in the
   way that the components do, and returns each broken rule:
   - a text that the person typed is stored, or stays on the page;
   - a newer text of somebody else goes away only after the person saw it;
   - Undo brings the stage and its text back;
   - no part of the record changes without an edit, and one save is out at a time;
   - alone, a person does not conflict with their own saves;
   - the words of a part follow the same rules, a part goes or comes only when the person asked for
     it, and alone, the stored proposal is the one that the person made. */

export type Op = { k: string; a: number; b: number; c: number };
export type Mode = { other: boolean; faults: boolean; readFails: boolean; oldReads: boolean; windowBlur: boolean; http5: boolean; refuse: boolean; late: boolean };
type Any = any;
const mk = (id: string, label: string, extra: Any = {}): Any => ({ id: `needs_${id}`, label, gating_field: id, is_terminal: false, ownership_mode: "worker", instructions: `base-${id}`, review_questions: [`q-${id}`], ...extra });
const start = (): Any => ({
  worker_type: "sample", label: "Sample", guidance: "base-all", other_field: { deep: [1, 2] },
  stages: [mk("brief", "Brief"), mk("plan", "Plan", { design: { html: "x" }, structure: [{ id: "p" }] }), mk("build", "Build", { structure: ["p1", "p2", "p3"].map((id) => ({ id, kind: "text", label: `base-${id}`, guidance: "g" })), design: { layout: [{ columns: ["p1", "p2"] }, { part: "p3", label: false }] } }),
    mk("cmd", "Cmd", { ownership_mode: "command", command: { text: "run", time_limit_seconds: 5, secret_names: [], safe_to_rerun: true } }),
    { id: "done", label: "Done", gating_field: null, is_terminal: true, ownership_mode: null }],
  fields: ["brief:Brief", "plan:Plan", "build:Build", "cmd:Cmd"].map((x) => ({ id: x.split(":")[0], label: x.split(":")[1] })),
  profile: { specialist_skill: "s", default_model: "", default_reasoning_effort: null, toolset_profile: "default", default_backend: "codex" }
});
const micro = async () => { for (let i = 0; i < 25; i += 1) await null; };
const KINDS = ["text", "name", "questions"] as const;
type Kind = (typeof KINDS)[number];
const BUILD = "needs_build";
const V = (v: unknown) => JSON.stringify(v ?? null);

export async function run(ops: Op[], mode: Mode): Promise<string[]> {
  const bad: string[] = []; const fault = (m: string) => { if (!bad.includes(m)) bad.push(m); };
  let stored: Any = start();
  let clock = 0, token = 0;
  /* ---- what each value is ---- */
  type Commit = { at: number; allowed: Set<string>; stage: string; kind: Kind; value: string };
  const commits = new Map<string, Commit[]>();       // part -> commits of the person
  const others = new Set<string>();                    // part|value written by the other person
  const everStored = new Map<string, number>();         // part|value -> time
  const wroteAt = new Map<string, number>();
  const lastOf = new Map<string, string>();            // part -> last stored value, also of a removed stage
  const removedByOther = new Set<string>();
  const personRemoved = new Set<string>(), undone = new Set<string>();
  const removeSeen = new Map<string, Set<string>>();
  const waived = new Set<string>();                    // part: the person let the text go
  const madeStages = new Map<string, Any>();
  const parts = (r: Any): [string, string][] => [["text:all", V(r.guidance ?? "")], ...r.stages.filter((s: Any) => !s.is_terminal).flatMap((s: Any) => KINDS.map((k) => [`${k}:${s.id}`, V(partOf(r, { kind: k, stage: s.id }))] as [string, string]))];
  for (const [p, v] of parts(stored)) { everStored.set(p + v, 0); lastOf.set(p, v); }
  const extraOf = (s: Any) => { const { id, label, ownership_mode, instructions, review_questions, ...rest } = s; if (id === BUILD) { delete rest.structure; delete rest.design; } return rest; };
  const extras = new Map<string, Any>(stored.stages.map((s: Any) => [s.id, extraOf(s)]));

  /* ---- the proposal of one stage ---- */
  const proposalIn = (r: Any): StageProposal | null => { const s = stageOf(r, BUILD); return s ? proposalOf(s) : null; };
  const labels = (at: StageProposal | null) => new Map((at ? listOf(at, "") : []).map((part) => [part.id, part.label]));
  const partWords = new Map<string, { at: number; value: string; seen: Set<string> }[]>();
  const otherWords = new Set<string>(), storedWords = new Set<string>();
  const partsRemoved = new Map<string, Set<string>>(), everRemoved = new Map<string, Set<string>>(), partsAdded = new Set<string>(["p1", "p2", "p3"]), partsLost = new Set<string>();
  const proposalSteps: { was: StageProposal; is: StageProposal }[] = [];
  let made: StageProposal | null = proposalIn(start());
  function putProposal(next: Any, by: "me" | "other"): void {
    const was = labels(proposalIn(stored)), now = labels(proposalIn(next));
    for (const [id, label] of now) storedWords.add(`${id}|${label}`);
    if (!proposalIn(next) || !proposalIn(stored)) return;
    if (by === "other") { for (const [id, label] of now) if (was.get(id) !== label) otherWords.add(`${id}|${label}`); for (const id of was.keys()) if (!now.has(id)) partsLost.add(id); return; }
    for (const [id, old] of was) {
      const label = now.get(id);
      if (label === undefined) {
        if (!everRemoved.has(id)) fault(`P1 page removed the part ${id} and nobody asked`);
        else if (otherWords.has(`${id}|${old}`) && !everRemoved.get(id)!.has(old)) fault(`P2 a removed part had unseen words of the other`);
      } else if (label !== old) {
        const mine = partWords.get(id)?.findLast((x) => x.value === label);
        if (!mine) fault(`P1 page wrote ${id} ${old}->${label} without an edit`);
        else if (otherWords.has(`${id}|${old}`) && !mine.seen.has(old)) fault("P2 silent overwrite of a part");
      }
    }
    for (const id of now.keys()) if (!was.has(id) && !partsAdded.has(id)) fault(`P1 page added the part ${id} and nobody asked`);
  }
  function changeProposal(make: (was: StageProposal) => StageProposal, undone?: { was: StageProposal; is: StageProposal }): void {
    const was = proposalIn(page.shown); if (!was || page.isGone(BUILD)) return;
    const is = make(was); if (same(was, is)) return;
    clock += 1;
    const before = labels(was), after = labels(is);
    for (const [id, label] of after) if (before.get(id) !== label) {
      partsAdded.add(id); partsLost.delete(id); partsRemoved.delete(id);
      const list = partWords.get(id) ?? [];
      const base = list.findLast((x) => x.value === before.get(id));
      list.push({ at: clock, value: label, seen: new Set([...(before.has(id) ? [before.get(id)!] : []), ...(base?.seen ?? [])]) }); partWords.set(id, list);
    }
    for (const [id, label] of before) if (!after.has(id)) {
      const seen = new Set([label, labels(proposalIn(page.saved)).get(id) ?? "", ...(partWords.get(id)?.flatMap((x) => [...x.seen]) ?? []), ...(everRemoved.get(id) ?? [])]);
      partsRemoved.set(id, seen); everRemoved.set(id, seen);
    }
    made = is;
    if (undone) { page.undoProposal(BUILD, undone.was, undone.is); return; }
    proposalSteps.push({ was, is });
    page.propose(BUILD, diff(was, is), was);
  }

  function put(next: Any, by: "me" | "other"): void {
    clock += 1;
    putProposal(next, by);
    if (by === "me") {
      if (!same(next.other_field, stored.other_field) || !same(next.profile, stored.profile)) fault("R6 record field changed");
      const now = new Map(parts(next));
      for (const [p, was] of parts(stored)) {
        const v = now.get(p);
        const id = p.slice(p.indexOf(":") + 1);
        if (v === undefined) {
          if (!personRemoved.has(id) && !removeSeen.has(id)) fault(`R1 page removed ${id} and nobody asked`);
          else if (others.has(p + was) && !removeSeen.get(id)?.has(p + was)) fault(`R2 remove dropped unseen text of the other ${p}`);
          continue;
        }
        if (v === was) continue;
        const c = commits.get(p)?.findLast((x) => x.value === v);
        if (!c) { fault(`R1/R2 page wrote ${p} ${was}->${v} without an edit`); continue; }
        if (others.has(p + was) && !c.allowed.has(was)) fault(`R2 silent overwrite of ${p}`);
        if ((wroteAt.get(p) ?? 0) > c.at) fault(`R1 older text of the person replaced newer ${p}`);
      }
      for (const [p, v] of now) if (v !== lastOf.get(p)) wroteAt.set(p, commits.get(p)?.findLast((x) => x.value === v)?.at ?? 0);
      const had = new Set(stored.stages.map((s: Any) => s.id));
      for (const s of next.stages) {
        if (extras.has(s.id) && !same(extraOf(s), extras.get(s.id))) fault(`R6 fields of ${s.id} changed`);
        if (!extras.has(s.id)) extras.set(s.id, extraOf(s));
        if (had.has(s.id) || s.is_terminal) continue;
        for (const k of KINDS) {
          const p = `${k}:${s.id}`, v = V(partOf(next, { kind: k, stage: s.id })), was = lastOf.get(p);
          // Somebody else changed the stage and then removed it, so the server has no such text to keep.
          if (was === undefined || v === was || (removedByOther.has(s.id) && others.has(p + was))) continue;
          const c = commits.get(p)?.findLast((x) => x.value === v), o = commits.get(p)?.findLast((x) => x.value === was);
          if (!c || (o && o.at > c.at)) fault(`R5 undo brought ${p} back as ${v}, it was ${was}`);
        }
      }
      if (next.fields.length !== next.stages.length - 1) fault("R6 fields and stages do not agree");
    } else {
      const now = new Map(parts(next)), before = new Map(parts(stored));
      for (const [p, v] of now) if (before.get(p) !== v) { others.add(p + v); wroteAt.set(p, 0); }
      for (const s of stored.stages) if (!stageOf(next, s.id)) removedByOther.add(s.id);
      for (const s of next.stages) if (!extras.has(s.id)) extras.set(s.id, extraOf(s));
    }
    for (const [p, v] of parts(next)) {
      everStored.set(p + v, clock); lastOf.set(p, v);
      const m = /@([a-z_0-9]+)/.exec(v); if (m && m[1] !== p.slice(p.indexOf(":") + 1)) fault(`R3 text of ${m[1]} landed in ${p}`);
    }
    stored = structuredClone(next);
  }

  /* ---- the net ---- */
  type Req = { kind: "save" | "read"; record?: Any; from?: Any; result?: () => void; done: (v: Any) => void; fail: (e: unknown) => void };
  let req: Req | null = null;
  let query: Any = null;
  let answered: Any = null;
  let sends = 0;
  const door = {
    save: (record: Any, from: Any) => { if (req) fault("R3 two saves at once"); sends += 1; return new Promise<Any>((done, fail) => { req = { kind: "save", record: structuredClone(record), from: structuredClone(from), done, fail }; }).then((a) => { query = null; answered = a; return a; }); },
    read: () => new Promise<Any>((done, fail) => { if (req) fault("two requests"); req = { kind: "read", done, fail }; })
  };
  let held: (() => void) | null = null;
  const page = new WorkflowSaves(start(), door);
  const err = (code: string) => new PlannerFetchError(code, code, code === "http_error" ? { status: 500 } : {});
  function land(f: number): void {
    const r = req; if (!r || r.result) return;
    if (r.kind === "read") {
      if (mode.readFails && f % 10 < 4) { r.result = () => r.fail(err("network")); return; }
      const copy = structuredClone(stored); r.result = () => r.done(copy); return;
    }
    const commit = (): boolean => { if (!same(r.from, stored)) return false; put(r.record, "me"); return true; };
    const n = f % 20;
    const conflict = () => { r.result = () => r.fail(err("revision_conflict")); };
    if (mode.faults && n < 3) { r.result = () => r.fail(err(n ? "timeout" : "network")); return; }
    if (mode.faults && n < 6) { commit(); r.result = () => r.fail(err("timeout")); return; }
    if (mode.late && n >= 10 && n < 13) { held = () => { commit(); }; r.result = () => r.fail(err("timeout")); return; }
    if (mode.http5 && n === 6) { r.result = () => r.fail(err("http_error")); return; }
    if (mode.http5 && n === 7) { commit(); r.result = () => r.fail(err("http_error")); return; }
    if (mode.refuse && n === 8) { r.result = () => r.fail(err("validation")); return; }
    if (mode.faults && n === 9) { if (!commit()) return conflict(); r.result = () => r.fail(err("skill_save_incomplete")); return; }
    if (!commit()) return conflict();
    const copy = structuredClone(stored); r.result = () => r.done(copy);
  }
  async function answer(): Promise<void> {
    const r = req; if (!r?.result) return; req = null; if (r.kind === "read" && !mode.oldReads) query = null; r.result(); await micro();
    if (answered) { const a = structuredClone(answered); answered = null; page.receive(a); await micro(); }
  }

  /* ---- the page, as the components use the queue ---- */
  let selected = "needs_brief";
  let editing: { kind: Kind; stage: string; from: unknown; value: unknown } | null = null;
  const shownOf = (kind: Kind, stage: string) => partOf(page.shown, { kind, stage });
  function follow(): void {
    if (selected !== "all" && !stageOf(page.shown, selected)) {
      const e = editing; const old = selected;
      if (e) { editing = null; if (e.kind === "name" || !mode.windowBlur) commitEdit(e); }
      page.leaveStage(old); waiveSaved(old); selected = page.shown.stages[0]!.id;
      if (e) page.stopTyping();
    }
  }
  const letGo = new Set<string>();
  function waiveSaved(_stage: string): void { for (const p of letGo) { waived.add(p); } letGo.clear(); }
  function commitEdit(e: NonNullable<typeof editing>): void {
    if (same(e.value, e.from)) return;
    if (e.kind === "text" && same(e.value, shownOf("text", e.stage))) return;
    clock += 1;
    const p = `${e.kind}:${e.stage}`, value = V(e.value), from = V(e.from);
    const list = commits.get(p) ?? [];
    const base = list.findLast((x) => x.value === from);
    list.push({ at: clock, allowed: new Set([from, ...(base?.allowed ?? [])]), stage: e.stage, kind: e.kind, value });
    commits.set(p, list); waived.delete(p); letGo.delete(p);
    page.type({ kind: e.kind, stage: e.stage, value: e.value } as WorkflowChange & { kind: "text" }, e.from);
  }
  function blur(): void { const e = editing; if (!e) return; editing = null; commitEdit(e); page.stopTyping(); }
  function open(id: string): void { if (id === selected) return; const old = selected; selected = id; waivedOn(old); page.leaveStage(old); }
  function waivedOn(stage: string): void { for (const e of page.edits) if (e.change.stage === stage && e.showsSaved) waived.add(`${e.change.kind}:${stage}`); }
  const pick = <T,>(list: readonly T[], n: number): T | undefined => list.length ? list[n % list.length] : undefined;
  const movable = () => page.shown.stages.filter((s: Any) => !s.is_terminal && s.id !== "needs_brief");
  const newValue = (kind: Kind, stage: string, c: number): unknown => {
    token += 1;
    const from = shownOf(kind, stage);
    if (c % 12 === 0) return kind === "questions" ? [] : kind === "text" ? "" : from;
    if (c % 12 === 1) return partOf(page.saved, { kind, stage }) ?? from;
    return kind === "questions" ? [`Q${token}@${stage}`] : `${kind}${token}@${stage}`;
  };
  async function op({ k, a, b, c }: Op): Promise<void> {
    if (held && b % 3 === 0) { held(); held = null; }
    switch (k) {
      case "start": {
        blur();
        const stage = a % 9 === 0 ? "all" : pick(page.shown.stages.filter((s: Any) => !s.is_terminal), a)!.id;
        open(stage);
        const kind = stage === "all" ? "text" : KINDS[b % 3]!;
        if (kind === "name" && page.isGone(stage)) return;
        editing = { kind, stage, from: shownOf(kind, stage), value: newValue(kind, stage, c) }; page.typing = stage; return;
      }
      case "end": blur(); return;
      case "winblur": if (mode.windowBlur && editing && editing.kind !== "name") blur(); return; // A name stays under the cursor.
      case "own": { blur(); const s = stageOf(page.shown, selected); if (s && !s.is_terminal && !page.isGone(selected)) page.own(selected, a % 2 ? "worker" : "user"); return; }
      case "move": { blur(); const s = pick(movable(), a); const t = pick(page.shown.stages.filter((x: Any) => x.id !== s?.id && x.id !== "needs_brief"), b); if (s && t) page.move(s.id, t.id); return; }
      case "remove": {
        blur(); const s = pick(movable(), a); if (!s) return; open(s.id);
        const seen = new Set([...parts(page.saved), ...parts(page.shown)].filter(([p]) => p.endsWith(`:${s.id}`)).map(([p, v]) => p + v));
        removeSeen.set(s.id, new Set([...(removeSeen.get(s.id) ?? []), ...seen]));
        const i = page.shown.stages.indexOf(s); personRemoved.add(s.id); undone.delete(s.id);
        page.remove(s.id); selected = page.shown.stages[Math.max(0, i - 1)]?.id ?? "all"; page.leaveStage(s.id); return;
      }
      case "undo": { blur(); const id = page.removed?.stage.id; if (!id) return; page.undoRemove(); personRemoved.delete(id); undone.add(id); open(id); return; }
      case "forget": if (page.removed) page.forgetRemoved(page.removed); return;
      case "add": {
        blur(); const { stage, field } = page.newStage(); token += 1;
        const id = `needs_new${token}`; const label = `name${token}@${id}`;
        const end = page.shown.stages.find((s: Any) => s.is_terminal)!.id;
        madeStages.set(id, label); clock += 1; commits.set(`name:${id}`, [{ at: clock, allowed: new Set(), stage: id, kind: "name", value: V(label) }]);
        page.add({ ...stage, id, gating_field: `new${token}`, label } as Any, { ...field, id: `new${token}`, label }, end);
        const old = selected; selected = id; waivedOn(old); page.leaveStage(old); return;
      }
      case "button": {
        blur(); const id = a % 2 ? selected : pick(["all", ...page.shown.stages.map((s) => s.id)], b)!; open(id);
        const add = page.editOf("add", id), name = page.editOf("name", id);
        const visible = [add?.state === "failed" ? add : name, page.editOf("text", id), page.editOf("questions", id), page.proposalProblem(id)].filter((e): e is Edit => Boolean(e && ["failed", "changed"].includes(e.state)));
        const e = pick(visible, c); if (!e) return;
        if (e.state === "failed") page.retry(e);
        else if (!e.showsSaved && c % 3 === 0) page.showSaved(e);
        else if (e.change.kind === "proposal") { const now = labels(proposalIn(page.saved)); for (const path of Object.keys(e.change.patch.set)) partWords.get(path)?.at(-1)?.seen.add(now.get(path) ?? ""); page.saveMine(e); }
        else { const p = `${e.change.kind}:${id}`; const v = V(partOf(page.saved, e.change)); commits.get(p)?.findLast((x) => x.value === V((e.change as Any).value))?.allowed.add(v); page.saveMine(e); }
        return;
      }
      case "part": {
        blur(); token += 1;
        const was = proposalIn(page.shown); if (!was || page.isGone(BUILD)) return; open(BUILD);
        const list = listOf(was, ""), one = pick(list, a)?.id, value = `W${token}`;
        const kind = ["words", "words", "words", "optional", "add", "remove", "order", "undo"][b % 8]!;
        if (kind === "add") changeProposal((at) => insert(at, `n${token}`, { id: `n${token}`, kind: "text", label: value, guidance: "g" }, one, c % 2 ? "before" : "after"));
        else if (kind === "undo") { const step = proposalSteps.pop(); if (step) changeProposal((at) => applyPatch(at, undoPatch(step.was, step.is, at)), step); }
        else if (!one) return;
        else if (kind === "words") changeProposal((at) => setFields(at, one, { label: value }));
        else if (kind === "optional") changeProposal((at) => setFields(at, one, { optional: (partAt(at, one) as Any).optional ? undefined : true }));
        else if (kind === "remove") changeProposal((at) => drop(at, one));
        else changeProposal((at) => shift(at, one, c % 2 ? 1 : -1));
        return;
      }
      case "leavepage": blur(); if (page.removed) page.forgetRemoved(page.removed); selected = page.shown.stages[0]!.id; return;
      case "land": land(a); return;
      case "answer": await answer(); return;
      case "net": land(a); await answer(); return;
      case "qread": query = structuredClone(stored); return;
      case "qgive": if (query) { const q = query; query = null; page.receive(q); } return;
      case "other": {
        if (!mode.other) return;
        const s: Any = pick(stored.stages.filter((x: Any) => !x.is_terminal), a); token += 1;
        if (c % 3 === 0) {
          const at = proposalIn(stored), one = at && pick(listOf(at, ""), a)?.id; if (!at || !one) return;
          const next = b % 4 === 0 ? drop(at, one) : b % 4 === 1 ? shift(at, one, 1) : setFields(at, one, { label: `X${token}` });
          put(applyChange(stored, { kind: "proposal", stage: BUILD, patch: diff(at, next) }), "other"); return;
        }
        const kind = ["text", "questions", "name", "text", "all", "owner", "move", "add", "remove"][b % 9]!;
        let ch: Any;
        if (kind === "all") ch = { kind: "text", stage: "all", value: `O${token}@all` };
        else if (kind === "text" || kind === "name") ch = { kind, stage: s.id, value: `O${token}@${s.id}` };
        else if (kind === "questions") ch = { kind, stage: s.id, value: [`O${token}@${s.id}`] };
        else if (kind === "owner") { if (s.ownership_mode === "command") return; ch = { kind, stage: s.id, value: s.ownership_mode === "worker" ? "user" : "worker" }; }
        else if (s.id === "needs_brief" && kind !== "add") return;
        else if (kind === "move") ch = { kind, stage: s.id, before: "done" };
        else if (kind === "remove") ch = { kind, stage: s.id };
        else ch = { kind: "add", stage: `needs_o${token}`, added: mk(`o${token}`, `O${token}`), field: { id: `o${token}`, label: `O${token}` }, before: "done" };
        put(applyChange(stored, ch), "other"); return;
      }
    }
  }
  const noted = new Set<string>();
  const partNoted = new Set<string>();
  function live(): void {
    follow();
    if (page.notes.has(proposalNote(BUILD))) for (const [id, list] of partWords) partNoted.add(`${id}|${list.at(-1)!.value}`);
    const shownNow = proposalIn(page.shown);
    if (!mode.other && !mode.refuse && !personRemoved.has(BUILD) && shownNow && made && !same(shownNow, made)) fault("P3 the card shows another proposal than the one that the person made");
    page.notes.forEach((_n, stage) => { const l = commits.get(`name:${stage}`); if (l) noted.add(`${stage}|${l.at(-1)!.value}`); });
    for (const e of page.edits) {
      if (!mode.other && (e.state === "changed" || e.state === "gone")) fault(`R3 the person conflicts with himself: ${e.change.kind} is ${e.state}`);
      if (["changed", "failed", "gone"].includes(e.state) && e.change.stage !== "all" && !stageOf(page.shown, e.change.stage)) fault(`R1 ${e.change.kind} is ${e.state}, and its stage is not on the page`);
      if (e.state === "gone" && !page.isGone(e.change.stage)) fault(`R1 ${e.change.kind} says gone, and the stage is there`);
      if (e.state === "gone" && e.showsSaved) fault(`R1 ${e.change.kind} is gone and hidden behind the saved text, no button`);
    }
    if (!mode.other) page.notes.forEach((n) => { if (n.kind === "changed") fault("R3 the person conflicts with himself: a choice went back"); });
  }
  try {
    for (const o of ops) { await op(o); await micro(); live(); }
    /* ---- everything settles, with a good net ---- */
    blur(); await micro(); (held as (() => void) | null)?.();
    const quiet = { ...mode }; mode = { ...mode, faults: false, readFails: false, http5: false, refuse: false };
    const before = sends; let turn = 0;
    for (; turn < 200; turn += 1) { if (!req) { if (turn > 0 && !req) { query = structuredClone(stored); page.receive(query); query = null; await micro(); live(); if (!req) break; } } land(19); await answer(); live(); }
    mode = quiet;
    if (turn >= 200 || sends - before > 60) fault("R4 the queue does not end");
  } catch (error) { fault(`throws ${String((error as Error).stack).slice(0, 300)}`); }
  await micro(); live();

  for (const e of page.edits) {
    if (e.state === "sending") fault("R4 an edit stays sending");
    if (e.state === "waiting") { const add = page.editOf("add", e.change.stage); if (add?.state !== "failed" && page.proposalProblem(e.change.stage) === undefined) fault(`R4 ${e.change.kind} waits for ever`); }
  }
  if (page.edits.length === 0 && page.gone.length === 0 && !same(page.shown, stored)) fault("page and server differ at the end");
  for (const [p, list] of commits) {
    const last = list.at(-1)!; const { stage, kind } = last;
    if (waived.has(p) || (personRemoved.has(stage))) continue;
    const e = page.edits.findLast((x) => x.change.kind === kind && x.change.stage === stage);
    if (kind === "name" && noted.has(`${stage}|${last.value}`)) continue;
    if (stage !== "all" && !stageOf(page.shown, stage) && !(removedByOther.has(stage) && everStored.has(p + last.value))) { fault(`${undone.has(stage) ? "R5 (undo)" : "R1"} the stage of typed ${kind} is not on the page`); continue; }
    if (e && !e.showsSaved && V((e.change as Any).value) === last.value) continue;
    if (e?.showsSaved) continue;
    if (kind === "name" && page.editOf("add", stage)) continue;
    if (everStored.has(p + last.value)) {
      const now = lastOf.get(p)!; const mine = list.findLast((x) => x.value === now);
      if (now !== last.value && !others.has(p + now) && mine && mine.at < last.at) fault(`R1 older ${kind} is stored at the end`);
      continue;
    }
    if (kind === "name" && page.notes.has(stage)) continue;
    fault(`R1 typed ${kind} is lost`);
  }
  const last = proposalIn(stored);
  if (last && made && !personRemoved.has(BUILD) && !undone.has(BUILD)) {
    const shown = labels(proposalIn(page.shown));
    if (!mode.other && !mode.refuse && page.edits.length === 0 && !same(last, made)) fault("P3 the stored proposal is not the one that the person made");
    for (const [id, list] of partWords) {
      const { value } = list.at(-1)!;
      if (partsRemoved.has(id) || partsLost.has(id) || partNoted.has(`${id}|${value}`) || storedWords.has(`${id}|${value}`) || shown.get(id) === value) continue;
      if (page.edits.some((e) => e.change.kind === "proposal" && e.showsSaved) || removedByOther.has(BUILD)) continue;
      fault(`P1 the words of a part are lost`);
    }
    for (const id of partsRemoved.keys()) if (!mode.other && !mode.refuse && page.edits.length === 0 && labels(last).has(id)) fault("P1 a removed part came back");
  }
  for (const id of undone) if (!personRemoved.has(id) && !removedByOther.has(id) && !stageOf(page.shown, id)) fault("R5 the stage did not come back after Undo");
  for (const id of undone) if (!personRemoved.has(id) && !removedByOther.has(id) && !stageOf(stored, id) && page.editOf("add", id) === undefined) fault("R5 after Undo the stage is not stored and nothing says so");
  for (const id of madeStages.keys()) if (!personRemoved.has(id) && !removedByOther.has(id) && !stageOf(page.shown, id)) fault("R1 a new stage is lost");
  return bad;
}

function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return (t ^ (t >>> 14)) >>> 0; }; }
const BAG = ["part", "part", "part", "part", "part", "part", "part", "start", "start", "start", "start", "end", "end", "end", "own", "move", "remove", "undo", "undo", "forget", "add", "button", "button", "leavepage", "land", "land", "answer", "answer", "net", "net", "net", "net", "qread", "qgive", "qgive", "other", "other", "other", "winblur"];
export function stepsOf(seed: number): Op[] { const r = rng(seed); const n = 5 + (r() % 30); return Array.from({ length: n }, () => ({ k: BAG[r() % BAG.length]!, a: r() % 1000, b: r() % 1000, c: r() % 1000 })); }
