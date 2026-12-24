<script lang="ts">
  /** A name whose words that stay stand still. The words that change roll as one piece. */
  import { tick, untrack } from "svelte";
  import RollingPart from "./RollingPart.svelte";

  let { name }: { name: string } = $props();
  let shown = untrack(() => name);
  let pieces = $state.raw({ head: "", middle: untrack(() => name), tail: "", turn: 0 });

  async function roll(next: string): Promise<void> {
    const was = shown.split(" "), now = next.split(" "), shorter = Math.min(was.length, now.length);
    let start = 0, end = 0;
    while (start < shorter && was[start] === now[start]) start += 1;
    while (end < shorter - start && was.at(-1 - end) === now.at(-1 - end)) end += 1;
    // Each word but the last has its space, so a word that comes in brings its own.
    const text = (words: string[], from: number, to: number) => words.slice(from, to).map((word, at) => from + at < words.length - 1 ? `${word} ` : word).join("");
    shown = next;
    const { turn } = pieces;
    pieces = { head: text(now, 0, start), middle: text(was, start, was.length - end), tail: text(now, now.length - end, now.length), turn };
    await tick();
    if (shown === next) pieces = { ...pieces, middle: text(now, start, now.length - end), turn: turn + 1 };
  }
  $effect(() => {
    const next = name;
    untrack(() => { if (next !== shown) void roll(next); });
  });
</script>

<span>{pieces.head}<RollingPart value={pieces.middle} turn={pieces.turn} />{pieces.tail}</span>

<style>
  span { white-space:pre; }
</style>
