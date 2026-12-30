<script lang="ts">
  /** One line under the card: what the hands can do at this moment. */
  import { onMount } from "svelte";
  import { keyCap } from "../../lib/keyboard/shortcuts";
  import { isPageBox } from "../../lib/keyboard/pageBox";
  let { kind, canGoBack }: { kind: "proposal" | "message" | "other"; canGoBack: boolean } = $props();
  let at = $state<"page" | "empty" | "words" | "choice">("page");
  function look(): void {
    const element = document.activeElement;
    if (element?.closest("[data-decision-row]")) at = "choice";
    else if (element instanceof HTMLTextAreaElement && isPageBox(element)) at = element.value.trim() ? "words" : "empty";
    else at = "page";
  }
  onMount(() => {
    const later = () => queueMicrotask(look);
    look();
    for (const type of ["focusin", "focusout", "input"]) window.addEventListener(type, later);
    return () => { for (const type of ["focusin", "focusout", "input"]) window.removeEventListener(type, later); };
  });
  const hints = $derived.by((): [string, string][] => {
    if (at === "choice") return [...((document.activeElement?.closest("[data-decision-row]")?.querySelectorAll("button:not(:disabled), a[href]").length ?? 0) > 1 ? [["← →", "choose"] as [string, string]] : []), ["↩", "do it"], ...(kind === "proposal" && document.activeElement?.matches("[data-accept][aria-haspopup]") ? [["↓", "reviewer"] as [string, string]] : []), ["esc", "not now"]];
    if (at === "words") return [kind === "proposal" ? ["↩", "send back or approve"] : ["↩", "send"], ["esc", "leave the box"]];
    const own: [string, string][] = kind === "other" ? [] : kind === "message" ? [["↩", "mark read"], ["", "Type to answer"]] : [["↩", "decide"], ["", "Type to add a note"]];
    return [...own, canGoBack ? ["← →", "cards"] : ["→", "next card"], [canGoBack ? "esc" : "←", "sidebar"]];
  });
</script>
<div class="review-keys" data-hand-hints={at}>{#each hints as [key, words] (key + words)}<span>{#if key}<kbd>{keyCap(key)}</kbd>{/if}{words}</span>{/each}</div>
<style>
  .review-keys { display:flex; justify-content:center; gap:22px; min-height:20px; }
  span { display:inline-flex; align-items:center; gap:7px; }
</style>
