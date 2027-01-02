import { Fragment, Slice, type Node, type Schema } from 'prosemirror-model';
import { MapResult, Step, StepMap, StepResult } from 'prosemirror-transform';

/** The block `from..to` goes to `at`. A place inside the block follows it. */
export class MoveMap extends StepMap {
  readonly from: number;
  readonly to: number;
  readonly at: number;

  constructor(from: number, to: number, at: number) {
    super(
      at >= to ? [from, to - from, 0, at, 0, to - from] : [at, 0, to - from, from, to - from, 0],
    );
    this.from = from;
    this.to = to;
    this.at = at;
  }

  /** At an edge of the block, `assoc` says to which side the place belongs. */
  override map(pos: number, assoc = 1): number {
    const { from, to, at } = this;
    const size = to - from;
    const inside =
      (pos > from || (pos === from && assoc > 0)) && (pos < to || (pos === to && assoc < 0));
    if (inside) return pos - from + (at >= to ? at - size : at);
    if (at >= to) {
      if (pos <= from) return pos;
      return pos < at || (pos === at && assoc < 0) ? pos - size : pos;
    }
    if (pos >= to) return pos;
    return pos > at || (pos === at && assoc > 0) ? pos + size : pos;
  }

  override mapResult(pos: number, assoc = 1): MapResult {
    // The constructor is not in the types, but each `StepMap` gives one.
    const Result = MapResult as unknown as new (
      pos: number,
      del: number,
      recover: null,
    ) => MapResult;
    return new Result(this.map(pos, assoc), 0, null);
  }

  override invert(): MoveMap {
    const { from, to, at } = this;
    const size = to - from;
    return at >= to ? new MoveMap(at - size, at, from) : new MoveMap(at, at + size, to);
  }
}

/**
 * A drag of a block. It holds no copy of the words, so words that somebody writes in the block at
 * the same moment go along with it.
 */
export class MoveStep extends Step {
  readonly from: number;
  readonly to: number;
  readonly at: number;

  constructor(from: number, to: number, at: number) {
    super();
    this.from = from;
    this.to = to;
    this.at = at;
  }

  override apply(doc: Node): StepResult {
    const { from, to, at } = this;
    if (at > from && at < to) return StepResult.fail('A block cannot go into itself');
    if (from < 0 || to > doc.content.size || at < 0 || at > doc.content.size)
      return StepResult.fail('This place is not in the page');
    const block = doc.resolve(from).nodeAfter;
    if (!block?.isBlock || block.nodeSize !== to - from)
      return StepResult.fail('No block stands there');
    if (at === from || at === to) return StepResult.ok(doc);
    const put = (page: Node) =>
      StepResult.fromReplace(page, at, at, new Slice(Fragment.from(block), 0, 0));
    const cut = (page: Node) => StepResult.fromReplace(page, from, to, Slice.empty);
    const [first, second] = at >= to ? [put, cut] : [cut, put];
    const half = first(doc);
    return half.doc ? second(half.doc) : half;
  }

  override getMap(): MoveMap {
    return new MoveMap(this.from, this.to, this.at);
  }

  override invert(): MoveStep {
    const { from, to, at } = this.getMap().invert();
    return new MoveStep(from, to, at);
  }

  override map(mapping: {
    map(pos: number, assoc?: number): number;
    mapResult(pos: number, assoc?: number): MapResult;
  }): MoveStep | null {
    const from = mapping.mapResult(this.from, 1);
    const to = mapping.mapResult(this.to, -1);
    const at = mapping.map(this.at, 1);
    if (from.deletedAfter || to.pos <= from.pos || (at > from.pos && at < to.pos)) return null;
    return new MoveStep(from.pos, to.pos, at);
  }

  override toJSON(): { stepType: string; from: number; to: number; at: number } {
    return { stepType: 'move', from: this.from, to: this.to, at: this.at };
  }

  static override fromJSON(_schema: Schema, json: unknown): MoveStep {
    const { from, to, at } = json as Record<string, unknown>;
    if (!Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(at))
      throw new RangeError('This is no move of a block');
    return new MoveStep(from as number, to as number, at as number);
  }
}
Step.jsonID('move', MoveStep);
