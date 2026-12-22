export type ReviewShown =
  | { kind: "choosing"; leaving?: string | null }
  | { kind: "end" }
  | { kind: "card"; key: string };

export interface ReviewChoiceQueue<T> {
  waiting: readonly T[];
  keyOf: (item: T) => string;
  lastWindow: boolean;
}

export function chooseShown<T>(queue: ReviewChoiceQueue<T>, leaving: string | null = null): ReviewShown {
  const next = queue.waiting.find(item => queue.keyOf(item) !== leaving);
  if (next !== undefined) return { kind: "card", key: queue.keyOf(next) };
  return queue.lastWindow ? { kind: "end" } : { kind: "choosing", leaving };
}

export function reconcileShown<T>(shown: ReviewShown, queue: ReviewChoiceQueue<T>, present: (key: string) => boolean): ReviewShown {
  if (shown.kind === "end") return shown;
  if (shown.kind === "card") return present(shown.key) ? shown : chooseShown(queue, shown.key);
  return chooseShown(queue, shown.leaving ?? null);
}

export function sameShown(left: ReviewShown, right: ReviewShown): boolean {
  if (left.kind === "card" && right.kind === "card") return left.key === right.key;
  if (left.kind === "choosing" && right.kind === "choosing") return (left.leaving ?? null) === (right.leaving ?? null);
  return left.kind === right.kind;
}
