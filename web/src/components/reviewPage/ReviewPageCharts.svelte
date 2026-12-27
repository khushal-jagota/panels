<script lang="ts">
  /** The charts of a Manager page, over their places in the final page of Review. The HTML gets only
   *  the size of a chart, so that it can keep the place. */
  import { setContext, untrack } from "svelte";
  import type { ChartBlock } from "../../../../server/shared/pages";
  import { shownReadError } from "../../lib/connectionSign";
  import { PAGE_CONTEXT, type PageContext } from "../../lib/pageKit/context";
  import { createPageContext } from "../../lib/pageKit/pageContext";
  import { createPageReadings } from "../../lib/pageKit/pageReadings.svelte";
  import { createPageRequestSessions } from "../../lib/pageKit/requestSessions";
  import type { ChartPlace, ChartSize } from "../../lib/reviewPage/chartPlaces";
  import ErrorLine from "../ErrorLine.svelte";
  import PageChart from "../pageKit/PageChart.svelte";

  let { charts, places, scale, windowSize, onsize, onnumbers }: {
    charts: readonly ChartBlock[];
    places: readonly ChartPlace[];
    scale: number;
    windowSize: string;
    onsize: (id: string, size: ChartSize) => void;
    /** The numbers came, changed, or cannot come. */
    onnumbers: () => void;
  } = $props();

  const pageId = "review-final-page";
  const readings = createPageReadings({ pageId: () => pageId, queryKey: () => ["review-page-readings"], path: () => "/api/managers/chief/review-page", page: () => ({ blocks: [...charts] }) });
  const sessions = createPageRequestSessions();
  setContext<PageContext>(PAGE_CONTEXT, createPageContext({
    pageId: () => pageId,
    page: () => ({ revision: 0, completed: false, status: "neutral", status_date: readings.data?.status_date }),
    readings: () => readings.data, narrow: () => false, sessions: () => sessions,
  }, { hasChart: (id) => readings.data?.covered.has(id) ?? false }));
  const error = $derived(shownReadError(readings.error, readings.data !== undefined));
  const shown = $derived(places.flatMap((place) => { const block = charts.find(({ id }) => id === place.id); return block ? [{ place, block }] : []; }));

  const drawn = new Map<string, HTMLElement>();
  /** A person opened something in these charts, so the page under them does not move. */
  let used = $state.raw<ReadonlySet<string>>(new Set());
  function say(id: string): void {
    const node = drawn.get(id);
    if (!node || used.has(id) || !node.offsetHeight || !node.offsetWidth) return;
    // offsetWidth rounds down, and the next word would then touch the figure.
    onsize(id, { width: Math.ceil(node.getBoundingClientRect().width / scale - 0.01), height: node.offsetHeight });
  }
  function measured(node: HTMLElement, id: string) {
    drawn.set(id, node);
    const observer = new ResizeObserver(() => say(id));
    observer.observe(node);
    return { destroy() { observer.disconnect(); drawn.delete(id); } };
  }
  $effect(() => {
    void windowSize;
    const came = readings.data ?? readings.error;
    untrack(() => {
      used = new Set();
      for (const id of drawn.keys()) say(id);
      if (came) onnumbers();
    });
  });
  const use = (id: string) => { if (!used.has(id)) used = new Set([...used, id]); };
</script>

<div class="charts" data-review-page-charts>
  {#each shown as { place, block }, index (place.id)}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="place" class:figure={place.figure} class:used={used.has(place.id)} onpointerdowncapture={() => use(place.id)} onkeydowncapture={() => use(place.id)}
      style={place.figure ? `${place.look};height:${place.height}px` : `width:${place.width}px`}
      style:left={`${place.left * scale}px`} style:top={`${place.top * scale}px`} style:transform={`scale(${scale})`}>
      <div class="drawn" use:measured={place.id}>
        {#if error && index === 0 && !place.figure}<ErrorLine {error} />{/if}
        <PageChart {block} figure={place.figure} />
      </div>
    </div>
  {/each}
</div>
{#if error && shown.length > 0 && shown[0]!.place.figure}<div class="error"><ErrorLine {error} /></div>{/if}

<style>
  /* A chart that a pointer inspects stands over the next one, and never over the message box. */
  .charts { position:absolute; inset:0; isolation:isolate; pointer-events:none; }
  .place { position:absolute; transform-origin:0 0; }
  .place:not(.figure) { pointer-events:auto; }
  .place.used { z-index:1; }
  .place:hover { z-index:2; }
  /* It takes the look of the words around it, and a press goes to the HTML under it. */
  .figure { display:flex; align-items:center; width:max-content; white-space:nowrap; }
  .figure :global(.chart-host) { container-type:normal; color:inherit; font:inherit; letter-spacing:inherit; }
  .error { position:absolute; left:0; bottom:0; }
</style>
