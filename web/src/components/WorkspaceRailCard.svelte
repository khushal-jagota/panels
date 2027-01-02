<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { onDestroy, untrack } from "svelte";
  import { createRailPreviewInput, opensInPlace, spaceOpensRow } from "../lib/workspaceRailInteraction";
  import { shownRailFocus, focusVisibleGroups } from "../lib/railFocus.svelte";
  import type { WorkspaceTicketGroup } from "../lib/workspaceRail";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import type { AvatarCharacter } from "../../../server/managers/logic/avatar";
  import { afterNextFrame, inQuietMoment, printScene } from "../lib/sidebarScene";
  import { wideLayout } from "../lib/stage/frame.svelte";
  import { sidebarHeader } from "../lib/sidebarHeader";
  import { timingProgress } from "../lib/motion/timings";
  import FeltAvatar from "./avatars/FeltAvatar.svelte";
  import { colourStep } from "../lib/stage/seams";
  import RailMark from "./RailMark.svelte";
  import ConversationSignalMark from "./ConversationSignalMark.svelte";
  import ManagerCrew from "./crew/ManagerCrew.svelte";
  import type { HeaderPlacement } from "../lib/crew/logic/places";
  import { staffWorking } from "../lib/crew/words";
  import { conversationSignalKind, type ConversationSignal } from "../lib/conversationSignal";
  import TicketGroups from "./TicketGroups.svelte";
  let { reordering = false, suppressBackgroundPreview=false, id, href, ticketHref, title, colour = null, chief = false, signal = undefined, conversationId = null, selected, selectedTicketId, groups, workingTickets = null, onSelect, onTicket, onHover, onWorkerHover, onLeave }: {
    reordering?: boolean;
    suppressBackgroundPreview?: boolean;
    id: string;
    href: string; ticketHref: (id: string) => string;
    title: string; colour?: string | null; chief?: boolean; signal?: Partial<ConversationSignal>; conversationId?: string | null; selected: boolean;
    selectedTicketId: string | null; groups: WorkspaceTicketGroup[];
    /** The IDs of all its Tickets that work now, or null while that is not known. */
    workingTickets?: readonly string[] | null;
    onSelect: () => void; onTicket: (id: string) => void;
    onHover: (target: HTMLElement, immediate?: boolean, focusTarget?: HTMLElement) => void; onWorkerHover: (target: HTMLElement, ticket: WorkItemTicketFacts, immediate?: boolean) => void; onLeave: () => void;
  } = $props();
  const large = $derived(shownRailFocus() === 0);
  const speech = $derived(large && !!colour);
  const kind = $derived(speech ? conversationSignalKind(signal) : null);
  let character = $state<AvatarCharacter>();
  const family = $derived(colour ?? "colour-steel");
  // The picture has hundreds of shapes. It is drawn once, before the first change to Managers only, and then stays.
  let pictured = $state(untrack(() => large));
  $effect.pre(() => { if (large) pictured = true; });
  // A picture that comes later than its hidden frame gets its first style only when something reads it.
  $effect(() => { if (character && !untrack(() => pictured)) return inQuietMoment(() => pictured = true); });
  // The portrait has the right size on the page at once. A growing one gets its larger drawing before the old one looks soft.
  const portraitPixels = $derived(large ? 104 : 52);
  let drawnPixels = $state(untrack(() => portraitPixels));
  $effect(() => {
    const next = portraitPixels, drawn = untrack(() => drawnPixels);
    if (next !== drawn) return (next > drawn ? afterNextFrame : inQuietMoment)(() => drawnPixels = next);
  });
  // Svelte's fade reads the opacity of each node, so each card styles the whole sidebar again.
  function sceneFade(_node: HTMLElement) {
    const timing = timingProgress("move");
    return { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : timing.duration, easing: timing.easing, css: (t: number) => `opacity: ${t}` };
  }
  let placement = $state.raw<HeaderPlacement>();
  let marks = $state<HTMLElement>();
  const owner = $derived(chief ? { kind: "chief" as const } : { kind: "manager" as const, id });
  let pointed = $state(false);
  let focused = $state(false);
  const lit = $derived(selected || pointed || focused || signal?.message_for_owner === true);

  // A new message can reveal a hidden Worker in Focus. Keep its place fixed during a drag.
  const visible = $derived(focusVisibleGroups(groups, shownRailFocus()));
  const held = $derived(reordering && shownRailFocus() === 1
    ? untrack(() => new Set(visible.flatMap(group => group.cards.map(row => row.id)))) : null);
  const shown = $derived.by(() => {
    if (!held) return visible;
    return groups.flatMap(group => {
      const cards = group.cards.filter(row => held?.has(row.id));
      return cards.length ? [{ ...group, cards }] : [];
    });
  });
  let bare = $derived(shown.length === 0);
  const head = createRailPreviewInput((target, immediate) => onHover(target, immediate), () => onLeave());
  const input = () => head;
  onDestroy(() => head.dispose());
</script>
<div class="manager-card-slot">
<section role="presentation" data-rail-motion={`card:${id}`} class="manager-card" data-avatar-gaze class:chief class:selected class:bare data-manager={chief ? undefined : id} style:--rail-mark-yours={colour ? colourStep(colour, "fill") : null} style:--rail-mark-yours-lit={colour ? colourStep(colour, "light") : null}>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="identity" data-has-preview use:sidebarHeader={{large, marked: !!colour, crewed: !!workingTickets?.length, title, onPlace: (next) => placement = next}} onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) { const head = event.currentTarget.querySelector<HTMLElement>('.item-head'); head?.click(); } }} onpointerenter={(event) => { pointed = true; if (!suppressBackgroundPreview) input().pointerEnter(event); }} onpointerleave={(event) => { pointed = false; input().leave(event); }} onpointerdown={(event) => { if (!(event.target as HTMLElement).closest('button, a')) input().down(event); }} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()}>
    <a class="item-head" aria-keyshortcuts={chief ? undefined : "Alt+ArrowUp Alt+ArrowDown"} data-signal={kind} class:lit class:marked={!!colour} {href} draggable="false" data-unread={signal?.message_for_owner === true} onclick={(event) => { if (!opensInPlace(event)) return; event.preventDefault(); if (input().click(event)) onSelect(); }} onkeydown={spaceOpensRow} aria-current={selected ? "page" : undefined} data-chief-destination={chief ? "" : undefined} onpointerenter={(event) => input().pointerEnter(event)} onpointerleave={(event) => {if (!(event.relatedTarget instanceof Node) || !event.currentTarget.closest(".identity")?.contains(event.relatedTarget)) input().leave(event);}} onpointerdown={(event) => input().down(event)} onpointermove={(event) => input().move(event)} onpointerup={() => input().end()} onpointercancel={() => input().cancel()} onfocus={(event) => { focused = true; input().focus(event); }} onblur={(event) => { focused = false; input().leave(event); }}>
      {#if pictured}
        <span class="dye" aria-hidden="true" data-shown={large ? "" : undefined} data-fill={selected || !wideLayout.current ? 2 : pointed || focused ? 1 : 0}
          style:--paint={colourStep(family, "lit")} style:--art-color={colourStep(family,"light")}
          style:--art-deep={colourStep(family,"deep")} style:--art-ink={colourStep(family,"fill")}>
          <span class="illustration"><span class="print" use:printScene={{ character, shown: large }}></span></span>
        </span>
      {/if}
      <span class="item-title">
        {#if colour}<FeltAvatar {owner} onPaint={(next) => character = next} size={drawnPixels} role="mini" markStep={lit ? "lit" : "rest"} class="rail-avatar" />{/if}
        <span class="item-name">{linkLabels(title)}</span>
        {#if speech && workingTickets}<span class="crew-words">{staffWorking(workingTickets.length)}</span>{/if}
      </span>
      <span class="signal" class:speech class:limited={signal?.account_used_up}>
        {#if speech}
          <span bind:this={marks} class="marks" role="img" aria-hidden={!kind} aria-label={kind === "message" ? "Unread message" : kind === "working" ? "Working" : undefined}
            data-conversation-id={kind ? conversationId : undefined} data-conversation-signal={kind}>
            {#snippet frame()}<rect x=".5" y=".5" width="25" height="18" rx="3"></rect>{/snippet}
            <svg class="letter" viewBox="0 0 26 19" focusable="false">{@render frame()}<path d="M2 3l11 8 11-8"></path></svg>
            <span class="own"><svg viewBox="0 0 26 19" focusable="false">{@render frame()}</svg><i></i><i></i><i></i></span>
          </span>
        {:else}
          <ConversationSignalMark {signal} {conversationId} />
        {/if}
        {#if signal?.account_used_up}<span class="limit-mark" title="Stuck"><RailMark kind="errored" name="Stuck" /></span>{/if}
      </span>
      {#if speech && colour && placement}
        <span class="crew-stage" transition:sceneFade>
          <ManagerCrew {id} {character} {colour} tickets={workingTickets} {placement} {pointed} lit={selected || pointed || focused}
            dots={() => kind === "working" && marks ? [...marks.querySelectorAll<HTMLElement>(".own i")] : []} />
        </span>
      {/if}
    </a>
  </div>
  <!-- Beside the header, a new row would make the browser style the whole picture again. -->
  <div class="card-tickets"><TicketGroups groups={shown} {selectedTicketId} {ticketHref} {onTicket} {onWorkerHover} {onLeave} /></div>
</section>
</div>
<style>
  .manager-card-slot { min-width:0; }
  .manager-card::before { content:""; position:absolute; inset:0; z-index:-2; border-radius:var(--rail-bubble-radius); background:var(--rail-bubble-fill); pointer-events:none; }
  :global(.manager-card-slot) + .manager-card-slot { margin-top:var(--rail-block-gap); }
  .manager-card { box-sizing:border-box; position:relative; display:flex; flex-direction:column; padding:0 var(--rail-bubble-pad) var(--rail-card-foot); border:0; isolation:isolate; z-index:1; transition:padding-bottom var(--timing-move-duration) var(--timing-ease); }
  .manager-card.bare { padding-bottom:0; }
  .identity { container-type:size; position:relative; z-index:1; margin:0 calc(-1 * var(--rail-bubble-pad)) var(--rail-head-gap); min-height:var(--rail-head-height); overflow:clip; border-radius:var(--rail-bubble-radius) var(--rail-bubble-radius) var(--radius-md) var(--radius-md); transition:margin-bottom var(--timing-move-duration) var(--timing-ease); }
  .manager-card.bare .identity { margin-bottom:0; border-radius:var(--rail-bubble-radius); }
  .card-tickets { display:contents; }
  /* Everything inside inherits a custom property, so a change of the header's key would restyle the whole picture. */
  .item-head { --key-step:initial; --key-shadow:initial; position:absolute; inset:0; display:block; color:inherit; text-decoration:none; cursor:pointer; -webkit-touch-callout:none; }
  .dye { position:absolute; inset:0; pointer-events:none; opacity:0; content-visibility:hidden; transition:opacity var(--timing-move-duration) var(--timing-ease),content-visibility var(--timing-move-duration) allow-discrete; }
  .dye[data-shown] { opacity:1; content-visibility:visible; }
  .item-head:not(.marked) { left:var(--space-3); }
  .item-title :global(.rail-avatar),.item-name,.signal {position:absolute;top:0;left:0;transform-origin:0 0;pointer-events:none}
  .item-title :global(.rail-avatar) {width:104px; height:104px; opacity:.94;transition:opacity var(--timing-state-duration) var(--timing-ease)}
  .lit :global(.rail-avatar) {opacity:1}
  .item-name {font-size:var(--type-rail-title);font-weight:var(--weight-title);line-height:var(--rail-title-line);letter-spacing:var(--rail-title-tracking);overflow-wrap:break-word;color:var(--rail-tone-title);transition:color var(--timing-state-duration) var(--timing-ease)}
  .item-name:global([data-bend]) {
    --drop:clamp(0px, (100cqh - var(--rail-head-height)) * var(--bend-drop) / var(--bend-grow), var(--bend-drop));
    transform:translate(min(calc(var(--rail-name-x) + var(--drop) * .18), calc(12px + (var(--bend-drop) - var(--drop)) * 4)), calc((var(--rail-head-height) - var(--rail-title-line)) / 2 + var(--drop)));
  }
  .lit .item-name {color:var(--rail-tone-title-bright)}
  .limit-mark { pointer-events:auto; flex:none; }
  .limited { gap:var(--space-1); }
  .speech .limit-mark { position:absolute; right:12px; top:12px; }
  .signal {display:flex;justify-content:flex-end;align-items:center;width:var(--rail-mark-column);height:var(--rail-title-line)}
  .item-head{--letter-ink:var(--surface-ink)}
  :global(html[data-theme=light]) .item-head{--letter-ink:var(--paper-card)}
  @media (max-width:720px) {
   .item-head{
    --tail-x:calc(var(--space-7)*2 - var(--space-1));
    --tail-y:var(--space-2);
    --speech-size:calc(var(--space-6) + var(--space-1));
    --speech-left:calc(var(--tail-x) + var(--speech-shift,0px));
   }
   .identity:global([data-stacked]) .item-head{--tail-x:calc(var(--space-7) + var(--space-6) - var(--space-1));--tail-y:var(--space-3)}
   @container (width <= 290px){.identity:not(:global([data-stacked])) .item-head{--tail-x:calc(var(--space-7) + var(--space-5) + var(--space-1))}}
   .identity:global([data-wrapped]):not(:global([data-stacked])) .item-head{--speech-shift:calc(var(--space-3) * -1);--speech-size:var(--space-6)}
  }
  .letter,.own{position:absolute;left:var(--speech-left);top:var(--tail-y);width:28px;aspect-ratio:26/19;opacity:0;
   filter:drop-shadow(0 1px 1.5px rgb(0 0 0 / 40%))}
  .letter{display:block;overflow:visible;scale:.84;transform-origin:12% 94%;
   transition:opacity var(--timing-state-duration) var(--timing-ease),scale var(--timing-move-duration) var(--timing-ease)}
  .letter rect{fill:color-mix(in srgb,var(--rail-mark-yours-lit) 35%,var(--tone-strong))}
  .letter path{fill:none;stroke:var(--letter-ink);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  :global(html[data-theme=light]) :is(.letter,.own){filter:drop-shadow(0 1px 2px rgb(var(--lift-rgb) / 24%))}
  :global(html[data-theme=light]) .letter rect{fill:var(--rail-mark-yours)}
  [data-signal="message"] .letter{opacity:1;scale:1}
  .own svg{position:absolute;inset:0;fill:#c9ccce;z-index:-1}
  .own{display:flex;align-items:center;justify-content:center;gap:3px;transition:opacity var(--timing-state-duration) var(--timing-ease)}
  .own i{width:4px;height:4px;border-radius:50%;background:var(--tone-tertiary)}
  [data-signal="working"] .own{opacity:1}
  .crew-stage{position:absolute;inset:0;pointer-events:none}
  .crew-words{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  /* Keep the existing name mask on the SVG and isolate only the patch behind the letter or the dots. */
  @property --speech-print-strength { syntax:"<percentage>";initial-value:100%;inherits:false }
  .print{display:block;position:absolute;inset:0;
   transition:--speech-print-strength var(--timing-state-duration) var(--timing-ease);
   mask-image:radial-gradient(ellipse calc(var(--space-6) + var(--space-2)) calc(var(--space-5) + var(--space-1)) at calc(var(--speech-left) + var(--speech-size)/2 - var(--space-2)) calc(var(--tail-y) + var(--space-3)),rgb(0 0 0 / var(--speech-print-strength)) 60%, black 100%)}
  :is([data-signal="working"],[data-signal="message"]) .print{--speech-print-strength:0%}
  @media (min-width:721px) {
   .identity:global([data-large]):not(:global([data-stacked])) .item-name{line-height:19px;text-wrap:balance}
   .dye{z-index:-2}
   .signal.speech{inset:0;width:auto;height:auto;z-index:-1}
   :is(.letter,.own){left:62px;top:auto;bottom:50px;width:29px;rotate:14deg;transform-origin:center}
   .identity:global([data-narrow]) :is(.letter,.own){left:51px;bottom:43px}
   .identity:global([data-stacked]) :is(.letter,.own){left:53px;top:10px;bottom:auto}
   .print{mask-image:none;left:auto;width:100%;contain:strict}
   /* As a container, the header makes each shape of its picture follow its height. Only a name that bends reads the height. */
   .identity:not(:global([data-name-bends])){container-type:normal}
   .identity:not(:global([data-visible])) .print{content-visibility:hidden}
   .identity:not(:global([data-visible])) .illustration :global(svg){transition:none}
  }
  @property --name-bend { syntax:"<number>";initial-value:0;inherits:false }
  @media (min-width:721px) and (prefers-reduced-motion:no-preference) {
   .identity:global([data-large][data-visible]){transition:height var(--timing-move-duration) var(--timing-ease),margin-bottom var(--timing-move-duration) var(--timing-ease)}
   /* Bow the path around the portrait. The offset is zero at both ends. */
   .identity:global([data-large][data-visible]) .item-name{
    --arc:calc(var(--name-bend) * (1 - var(--name-bend)));
    translate:calc(64px * var(--arc)) calc(48px * var(--arc));
    transition-property:color,transform,--name-bend;transition-duration:var(--timing-state-duration),var(--timing-move-duration),var(--timing-move-duration)
   }
   .identity:global([data-stacked]) .item-name{--name-bend:1}
   .identity:global([data-large][data-visible]) .item-title :global(.rail-avatar){transition-property:opacity,transform;transition-duration:var(--timing-state-duration),var(--timing-move-duration)}
  }
  @media (prefers-reduced-motion:reduce){
   .dye,.letter,.own,.print,.illustration :global(svg){transition:none!important}
  }
  .illustration{display:block;position:absolute;inset:0 0 auto;height:100%;overflow:clip;--shadow:var(--stage-ground)}
  .illustration :global(svg){mask-image:var(--print-mask,none);display:block;width:100%;height:100%;opacity:.64;transition:opacity var(--timing-move-duration) var(--timing-ease),content-visibility var(--timing-move-duration) allow-discrete}
  .illustration :global(svg:not(:only-child)){position:absolute;right:0;top:0}
  /* The drawing that waits for the other layout takes no part in the colour fades. */
  .identity:global([data-stacked]) .illustration :global(svg:first-child:not(:only-child)),
  .identity:not(:global([data-stacked])) .illustration :global(svg + svg){opacity:0!important;content-visibility:hidden}
  .illustration:after{content:'';position:absolute;inset:0;background-image:url("../lib/storybook/grain.png");background-size:120px;opacity:.13;mix-blend-mode:soft-light;transition:opacity var(--timing-move-duration) var(--timing-ease)}
  .illustration :global(.drift),.illustration :global(.plume){transition:transform var(--timing-move-duration) var(--timing-ease)}
  .illustration :global(.plume){transform:translateY(5px)}
  [data-fill]:not([data-fill="0"]) .illustration :global(.drift){transform:translate(-9px,2px)}
  [data-fill]:not([data-fill="0"]) .illustration :global(.plume){transform:none}
  @property --scene-depth{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-dusk{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-mid{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-ink{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-gleam{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-honey{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-cream{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-coral{syntax:"<color>";inherits:false;initial-value:transparent}
  @property --scene-aqua{syntax:"<color>";inherits:false;initial-value:transparent}
  .illustration{
   --depth:var(--scene-depth);
   --dusk:var(--scene-dusk);
   --mid:var(--scene-mid);
   --ink:var(--scene-ink);
   --gleam:var(--scene-gleam);
   --honey:var(--scene-honey);
   --cream:var(--scene-cream);
   --coral:var(--scene-coral);
   --aqua:var(--scene-aqua);
   transition-property:background-color,opacity,filter,--scene-depth,--scene-dusk,--scene-mid,--scene-ink,--scene-gleam,--scene-honey,--scene-cream,--scene-coral,--scene-aqua;transition-timing-function:var(--timing-ease);transition-duration:var(--timing-move-duration);
  }

  .illustration{
   --scene-depth:var(--surface-recessed);--scene-dusk:var(--surface-1);--scene-mid:var(--surface-raised);
   --scene-ink:var(--tone-faint);--scene-gleam:var(--tone-tertiary);--scene-honey:var(--tone-secondary);
   --scene-cream:var(--tone-tertiary);--scene-coral:var(--tone-faint);--scene-aqua:var(--surface-input);
  }
  [data-fill="1"] .illustration{
   --mist:color-mix(in srgb,var(--art-color) 45%,var(--tone-faint));
   --scene-honey:var(--mist);--scene-coral:var(--mist);--scene-gleam:var(--mist);
   --scene-ink:color-mix(in srgb,var(--art-color) 25%,var(--surface-raised));--scene-aqua:var(--scene-ink);
   background-color:color-mix(in srgb,var(--paint) 28%,transparent);
  }
  [data-fill="1"] .illustration :global(svg){opacity:.82}
  [data-fill="2"] .illustration{
   --mist:color-mix(in srgb,var(--art-color) 76%,var(--tone-secondary));
   --scene-honey:var(--mist);--scene-coral:var(--mist);--scene-gleam:var(--mist);
   --scene-depth:color-mix(in srgb,var(--art-deep) 64%,var(--surface-recessed));
   --scene-dusk:var(--art-deep);
   --scene-ink:color-mix(in srgb,var(--art-ink) 65%,var(--tone-faint));
   --scene-aqua:var(--scene-ink);--scene-cream:color-mix(in srgb,var(--tone-primary) 70%,var(--art-color));
   background-color:color-mix(in srgb,var(--paint) 64%,transparent);
  }
  [data-fill="2"] .illustration :global(svg){opacity:.90}
  [data-fill="2"] .illustration:after{opacity:.20}
  /* The same print by day. At rest it is paper and soft grey ink. Pointed at, the sky takes a pale
     wash of the Manager's colour; open, a clear one. Every shade is the Manager's fill at a set
     lightness, so each picture has the same weight. */
  :global(html[data-theme=light]) .illustration{
   --scene-depth:var(--scene-paper-depth);--scene-dusk:var(--scene-paper-dusk);--scene-mid:var(--scene-paper-mid);--scene-ink:var(--scene-paper-ink);--scene-aqua:var(--scene-paper-aqua);--shadow:var(--scene-dusk);
   --scene-gleam:var(--scene-paper-gleam);--scene-honey:var(--scene-gleam);--scene-coral:var(--scene-gleam);--scene-cream:var(--scene-paper-cream);
  }
  :global(html[data-theme=light]) .illustration :global(svg){opacity:.8}
  :global(html[data-theme=light]) .illustration:after{opacity:.05}
  :global(html[data-theme=light]) [data-fill="1"] .illustration{
   --scene-depth:oklch(from var(--art-ink) .66 calc(c * .62) h);--scene-dusk:oklch(from var(--art-ink) .84 calc(c * .42) h);--scene-mid:oklch(from var(--art-ink) .86 calc(c * .36) h);
   --scene-ink:oklch(from var(--art-ink) .78 calc(c * .50) h);--scene-gleam:oklch(from var(--art-ink) .56 calc(c * .80) h);--scene-cream:oklch(from var(--art-ink) .62 calc(c * .70) h);
   --scene-honey:var(--scene-gleam);--scene-coral:var(--scene-gleam);--scene-aqua:var(--scene-dusk);--shadow:var(--scene-dusk);
   background-color:oklch(from var(--art-ink) .945 min(c * .18, .034) h);
  }
  :global(html[data-theme=light]) [data-fill="2"] .illustration{
   --scene-depth:oklch(from var(--art-ink) .66 calc(c * .62) h);--scene-dusk:oklch(from var(--art-ink) .76 calc(c * .55) h);--scene-mid:var(--scene-dusk);
   --scene-ink:oklch(from var(--art-ink) .68 calc(c * .70) h);--scene-gleam:oklch(from var(--art-ink) .46 calc(c * .90) h);--scene-cream:oklch(from var(--art-ink) .97 calc(c * .10) h);
   --scene-honey:var(--scene-gleam);--scene-coral:var(--scene-gleam);--scene-aqua:var(--scene-dusk);--shadow:var(--scene-dusk);
   background-color:oklch(from var(--art-ink) .855 min(c * .46, .088) h);
  }
  :global(html[data-theme=light]) [data-fill="2"] .illustration:after{opacity:.10}
  /* The phone layout does not follow the Colour choice. */
  @media (min-width:721px) {
   .illustration{filter:saturate(var(--card-saturation))}
   [data-fill="1"] .illustration{background-color:color-mix(in srgb,var(--paint) calc(28% * var(--card-strength)),transparent)}
   [data-fill="2"] .illustration{background-color:color-mix(in srgb,var(--paint) calc(64% * var(--card-strength)),transparent)}
   :global(html[data-theme=light]) [data-fill="1"] .illustration{background-color:oklch(from var(--art-ink) .945 min(c * .18 * var(--card-strength), .034 * var(--card-strength)) h)}
   :global(html[data-theme=light]) [data-fill="2"] .illustration{background-color:oklch(from var(--art-ink) var(--card-paper-open) min(c * .46 * var(--card-strength), .088 * var(--card-strength)) h)}
  }
  @media (prefers-reduced-motion:reduce) { .illustration:after { transition:none; } }
  /* Marks in the card's colour (owner). The marks that need you (the dot, your Review icon, Paired)
     take the card's colour at its fill step, and its light step on a row or header pointed at,
     focused or open (DESIGN.md, "Colour steps"). Every spinner in the card is grey, the card's own
     and its Tickets'. Errored stays red and an agent's Review icon grey. A card whose colour is not
     known yet keeps the accent. */
  .manager-card { --rail-mark-yours-shown:var(--rail-mark-yours, var(--accent-bright)); }
  .identity:hover, .item-head:is(:focus-visible, [aria-current="page"]) { --rail-mark-yours-shown:var(--rail-mark-yours-lit, var(--accent-bright)); }
  .item-head :global(.stage-mark--current-running) { border-color:var(--border-color); border-top-color:var(--tone-tertiary); border-right-color:var(--tone-tertiary); }
  :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-moving), :global(.approved-rail .manager-card.rail-moving) { position:relative; z-index:1; transition:none; background:none; outline:none; }
  :global(.approved-rail .manager-card.rail-moving:where(.selected)) { z-index:2; }
  :global(.approved-rail .rail-travelling), :global(.approved-rail .workspace-ticket-bucket .worker-row.rail-travelling) { z-index:2; }
  :global(.approved-rail .manager-card.rail-travelling-card) { z-index:3; }
  :global(.approved-rail .stage-mark.rail-moving) { background:transparent; outline:none; }
  @media (prefers-reduced-motion:reduce) { :global(.approved-rail *) { transition:none!important; animation:none!important; } .manager-card::before { transition:none; } }
  a:focus-visible { outline:none; }
</style>
