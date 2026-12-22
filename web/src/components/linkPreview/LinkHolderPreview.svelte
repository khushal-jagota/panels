<script lang="ts">
  /** A link to a Ticket, a Manager or The Boss shows the sidebar's own preview, at the link. When the
   *  page does not hold its facts, the words of the link are the title until they come. */
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import type { NavigationPresentation } from "../../lib/navigation/presentation";
  import { holderPreview } from "../../lib/navigation/views/holderPreview.svelte";
  import { selectedWorkspace } from "../../lib/navigation/views/ticket.svelte";
  import { leaveLink, leaveLinkPreview } from "../../lib/linkHover.svelte";
  import type { PreviewHolder } from "../../lib/linkPreview/describe";
  import type { Box } from "../../lib/linkPreview/place";
  import WorkspaceRailHover from "../WorkspaceRailHover.svelte";

  let { holder, words, line, instant, onenter, ongone, press }: {
    holder: PreviewHolder;
    words: string;
    /** The line of the link while the preview is open. */
    line: Box | null;
    instant: boolean;
    onenter: () => void;
    /** The Ticket or Manager does not exist. */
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
  // The page's view holds only the rows near what is on screen. Any other is read on its own.
  const pageHolds = $derived(holds(page));
  const visible = $derived(line !== null);
  const own = selectedWorkspace(() => visible && !pageHolds ? holder : null);
  const read = $derived(own.current?.holder.id === holder.id ? own.current.workspace : null);
  const facts = holderPreview(() => ({ holder, visible, workspace: pageHolds ? page : read }));
  $effect(() => { if (visible && !pageHolds && read && !holds(read)) ongone(); });

  // The preview fades out where it stood.
  let stood = $state.raw<Box | null>(null);
  $effect.pre(() => { if (line) stood = line; });
</script>

<!-- A press on the preview opens the link, as a press on the sidebar's row does. Its buttons and links keep theirs. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="at-link" data-link-hover onclick={press}>
  <WorkspaceRailHover {visible} {instant} line={line ?? stood} title={facts.title ?? words} headline={facts.headline} worker={facts.worker}
    signal={facts.signal} conversationId={facts.conversationId} recap={facts.recap} recapUpdatedAt={facts.recapUpdatedAt} recapTarget={facts.recapTarget}
    onKeepOpen={onenter} onLeave={leaveLinkPreview} onHeadlineOpen={leaveLink} />
</div>

<style>
  .at-link { display: contents; cursor: pointer; }
</style>
