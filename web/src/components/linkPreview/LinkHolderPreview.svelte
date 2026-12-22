<script lang="ts">
  import { workingCrews } from "../../lib/crew/workingCrews.svelte";
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import type { NavigationPresentation } from "../../lib/navigation/presentation";
  import { holderPreview } from "../../lib/navigation/views/holderPreview.svelte";
  import { selectedWorkspace } from "../../lib/navigation/views/ticket.svelte";
  import { leaveLink, leaveLinkPreview } from "../../lib/linkHover.svelte";
  import type { PreviewHolder } from "../../lib/linkPreview/describe";
  import type { Box } from "../../lib/linkPreview/place";
  import { railFocus } from "../../lib/railFocus.svelte";
  import WorkspaceRailHover from "../WorkspaceRailHover.svelte";

  let { holder, words, line, instant, onenter, ongone, press }: {
    holder: PreviewHolder;
    words: string;
    line: Box | null;
    instant: boolean;
    onenter: () => void;
    ongone: () => void;
    press: (event: MouseEvent) => void;
  } = $props();

  const navigation = navigationApplication();
  const page = $derived.by(() => {
    const effective = navigation?.selectors.effective;
    return effective ? navigation!.presentationFor(effective) : null;
  });
  function holds(workspace: NavigationPresentation | null): boolean {
    if (!workspace) return false;
    if (holder.kind === "chief") return workspace.chief !== null;
    return (holder.kind === "ticket" ? workspace.ticketsById : workspace.managersById).has(holder.id);
  }
  const pageHolds = $derived(holds(page));
  const visible = $derived(line !== null);
  // The page holds only the rows near what is on screen.
  const own = selectedWorkspace(() => visible && !pageHolds ? holder : null);
  const read = $derived(own.current?.holder.id === holder.id ? own.current.workspace : null);
  const crews = workingCrews(() => railFocus.setting === 0 ? page?.workingTickets ?? null : null);
  const facts = holderPreview(() => ({ holder, visible, workspace: pageHolds ? page : read }), crews);
  $effect(() => { if (visible && !pageHolds && read && !holds(read)) ongone(); });

  let stood = $state.raw<Box | null>(null);
  $effect.pre(() => { if (line) stood = line; });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="at-link" data-link-hover onclick={press}>
  <WorkspaceRailHover {visible} {instant} line={line ?? stood} title={facts.title ?? words} headline={facts.headline} worker={facts.worker} staff={facts.staff}
    signal={facts.signal} conversationId={facts.conversationId} recap={facts.recap} recapUpdatedAt={facts.recapUpdatedAt} recapTarget={facts.recapTarget}
    onKeepOpen={onenter} onLeave={leaveLinkPreview} onHeadlineOpen={leaveLink} />
</div>

<style>
  .at-link { display: contents; cursor: pointer; }
</style>
