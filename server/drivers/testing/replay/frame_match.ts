/** Adapted from T3 Code b79d277cddaf65858418f29d73b87fcc3d1a19c5 (apps/server/scripts/acp-replay-agent.ts).
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: server/conversation/usage/T3-LICENSE.
 */
import { is_record } from '../../../core/records.ts';

export const ANY = '<any>';
const NUMBERED = /^<id:\d+>$/;
type Primitive = string | number | boolean | null;

export class ReplayBindings {
  readonly fixed: ReadonlyMap<string, string>;
  readonly #numbered = new Map<string, Primitive>();
  constructor(fixed: Readonly<Record<string, string>>) {
    this.fixed = new Map(Object.entries(fixed));
  }
  substitute(text: string): string {
    let result = text;
    for (const [placeholder, value] of this.fixed) result = result.replaceAll(placeholder, value);
    return result;
  }
  materialize(text: string): string {
    return this.substitute(text).replace(/<id:\d+>/g, (placeholder) => {
      const bound = this.#numbered.get(placeholder);
      if (typeof bound !== 'string')
        throw new Error(`${placeholder} inside a string has no bound text`);
      return bound;
    });
  }
  numbered(placeholder: string): Primitive | undefined {
    return this.#numbered.get(placeholder);
  }
  bind_all(values: ReadonlyMap<string, Primitive>): void {
    for (const [placeholder, value] of values) this.#numbered.set(placeholder, value);
  }
  holder_of(value: Primitive): string | undefined {
    for (const [placeholder, bound] of this.#numbered)
      if (Object.is(bound, value)) return placeholder;
    return undefined;
  }
}

export type FrameMatch =
  { readonly matched: true } | { readonly matched: false; readonly why: string };

function primitive(value: unknown): value is Primitive {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}
function compare(
  expected: unknown,
  actual: unknown,
  bindings: ReplayBindings,
  pending: Map<string, Primitive>,
  path: string,
): string | null {
  if (expected === ANY) return null;
  if (typeof expected === 'string' && NUMBERED.test(expected)) {
    if (!primitive(actual)) return `${path}: ${expected} needs a plain value`;
    const bound = bindings.numbered(expected) ?? pending.get(expected);
    if (bound !== undefined)
      return Object.is(bound, actual)
        ? null
        : `${path}: ${expected} is ${JSON.stringify(bound)}, not ${JSON.stringify(actual)}`;
    const holder =
      bindings.holder_of(actual) ?? [...pending].find(([, value]) => Object.is(value, actual))?.[0];
    if (holder !== undefined)
      return `${path}: ${JSON.stringify(actual)} is already ${holder}, not ${expected}`;
    pending.set(expected, actual);
    return null;
  }
  if (typeof expected === 'string') {
    let text: string;
    try {
      text = bindings.materialize(expected);
    } catch (error) {
      return `${path}: ${error instanceof Error ? error.message : String(error)}`;
    }
    return actual === text
      ? null
      : `${path}: expected ${JSON.stringify(text)}, got ${JSON.stringify(actual)}`;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: expected an array`;
    if (actual.length !== expected.length)
      return `${path}: expected ${expected.length} elements, got ${actual.length}`;
    for (let index = 0; index < expected.length; index += 1) {
      const why = compare(expected[index], actual[index], bindings, pending, `${path}[${index}]`);
      if (why !== null) return why;
    }
    return null;
  }
  if (is_record(expected)) {
    if (!is_record(actual)) return `${path}: expected an object`;
    const expected_keys = Object.keys(expected).sort();
    const actual_keys = Object.keys(actual).sort();
    if (JSON.stringify(expected_keys) !== JSON.stringify(actual_keys))
      return `${path}: keys ${JSON.stringify(actual_keys)}, expected ${JSON.stringify(expected_keys)}`;
    for (const key of expected_keys) {
      const why = compare(expected[key], actual[key], bindings, pending, `${path}.${key}`);
      if (why !== null) return why;
    }
    return null;
  }
  return Object.is(expected, actual)
    ? null
    : `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
}

export function match_frame(
  expected: unknown,
  actual: unknown,
  bindings: ReplayBindings,
): FrameMatch {
  const pending = new Map<string, Primitive>();
  const why = compare(expected, actual, bindings, pending, '$');
  if (why !== null) return { matched: false, why };
  bindings.bind_all(pending);
  return { matched: true };
}

export function materialize_frame(frame: unknown, bindings: ReplayBindings): unknown {
  if (typeof frame === 'string') {
    if (frame === ANY) throw new Error('an inbound frame cannot hold <any>');
    if (NUMBERED.test(frame)) {
      const bound = bindings.numbered(frame);
      if (bound === undefined) throw new Error(`${frame} has not been bound by an outbound frame`);
      return bound;
    }
    return bindings.materialize(frame);
  }
  if (Array.isArray(frame)) return frame.map((value) => materialize_frame(value, bindings));
  if (is_record(frame))
    return Object.fromEntries(
      Object.entries(frame).map(([key, value]) => [key, materialize_frame(value, bindings)]),
    );
  return frame;
}
