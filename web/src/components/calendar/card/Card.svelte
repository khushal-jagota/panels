<script lang="ts">
  /** One event. It does not know the grid, and the place around it says where it stands. */
  import { onMount, tick } from "svelte";
  import type { Snippet } from "svelte";
  import { copyToClipboard } from "../../../lib/clipboard";
  import { clock, DAY, dayLong, dayName, dayOf, length, span } from "../days";
  import Icon from "../parts/Icon.svelte";
  import Initials from "../parts/Initials.svelte";
  import { fillOf } from "../parts/colour";
  import type { CardEvent } from "../weeks.svelte";
  import { bits, cityOf, phoneLink, remindWords, ruleWords } from "./words";

  let { shown, h24, docked, ongrab, onpin, onclose, onagain, onforget, answer, actions }: {
    shown: CardEvent; h24: boolean;
    /** It stands at the side, and not beside its event. */
    docked: boolean;
    /** The person pulls the card at its top. */
    ongrab?: (event: PointerEvent) => void;
    onpin: () => void; onclose: () => void; onagain: () => void; onforget: () => void;
    /** Under the time: Yes, Maybe and No. */
    answer?: Snippet<[CardEvent]>;
    /** In the top line: Edit and More. */
    actions?: Snippet<[CardEvent]>;
  } = $props();
  const on = $derived(shown.on_grid), event = $derived(shown.event), details = $derived(shown.details);
  const soon = $derived(on.whole || on.over ? "" : on.startsIn <= 0 ? "Now" : on.startsIn <= 60 ? `In ${on.startsIn} min` : "");
  const last = $derived(dayOf(on.end - 1));
  const guests = $derived(details && (event.has_other_guests || details.guests.length > 1) ? details.guests : []);
  const organizes = (address: string | null) => address !== null && address === details?.organizer?.contact_address;
  const ANSWERS = { yes: "Yes", no: "No", maybe: "Maybe", waiting: "No answer yet" } as const;
  const DECLINES = { none: "Declines nothing", new: "Declines new invitations", all: "Declines all invitations" } as const;
  const lines = (words: string) => words.split("\n").map((line) => ({ item: /^[-*] /.test(line), bits: bits(line.replace(/^[-*] /, "")) }));
  /** The place of many calls is only their link, and the button says that already. */
  const place = $derived(event.place && event.place !== event.call?.link ? bits(event.place) : null);

  let copied = $state(false), timer: ReturnType<typeof setTimeout> | undefined, root: HTMLElement;
  async function copy(): Promise<void> {
    if (!await copyToClipboard(on.call!.link)) return;
    copied = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1500);
  }
  onMount(() => {
    // The keyboard goes into the card and, when it closes, back to where it was.
    const before = document.activeElement, card = root;
    // What holds the card shows it only after this, and nothing hidden can have the focus.
    void tick().then(() => root?.focus({ preventScroll: true }));
    return () => {
      clearTimeout(timer);
      // The card can be off the page already, and then nothing has the focus.
      const now = document.activeElement;
      if ((now === document.body || card.contains(now)) && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  });
  const grab = (press: PointerEvent) => { if (!docked && press.button === 0 && !(press.target as Element).closest("button, a")) { press.preventDefault(); ongrab?.(press); } };
</script>

{#snippet text(list: ReturnType<typeof bits>)}{#each list as bit, at (at)}{#if bit.bold}<b>{bit.text}</b>{:else if bit.link}<a href={bit.link} target={bit.link.startsWith("tel:") ? undefined : "_blank"} rel="noreferrer">{bit.text}</a>{:else}{bit.text}{/if}{/each}{/snippet}

<div class={["card", { docked }]} bind:this={root} tabindex="-1" role="group" aria-label={on.title} data-card={shown.key}>
  <div class="top" onpointerdown={grab} role="presentation">
    <span class="from"><i style:background={fillOf(shown.calendar?.colour ?? on.colour)}></i>{shown.calendar?.name ?? ""}</span>
    <span class="space"></span>
    {@render actions?.(shown)}
    <button type="button" class="sign" aria-label={docked ? "Put beside the event" : "Pin at the side"} title={docked ? "Put beside the event" : "Pin at the side"} aria-pressed={docked} onclick={onpin}><Icon name="pin" /></button>
    <button type="button" class="sign" aria-label="Close" title="Close" onclick={onclose}><Icon name="close" /></button>
  </div>
  <div class="body">
    {#if on.problem}<div class="told" role="alert"><p>Your change was not saved. {on.problem}.</p><div>{#if shown.tries_again}<button type="button" class="button button--secondary" onclick={onagain}>Try again</button>{/if}<button type="button" class="button button--ghost" onclick={onforget}>Leave it</button></div></div>{/if}
    {#if event.cancelled}<p class="note">The organizer cancelled this event</p>{/if}
    <h2 class:no={on.look === "no"}>{on.title}</h2>
    <p class="when">{#if on.whole}{last > dayOf(on.start) ? `${dayName(dayOf(on.start))} – ${dayName(last)}` : dayLong(dayOf(on.start))}
      {:else if on.end - on.start >= DAY}{dayName(dayOf(on.start))}, {clock(on.start, h24)} –<br>{dayName(dayOf(on.endClock))}, {clock(on.endClock, h24)}
      {:else}{dayLong(dayOf(on.start))}<br>{on.agent === null && on.end > on.start ? span(on.start, on.endClock, h24) : clock(on.start, h24)}{/if}{#if soon}<b class="soon">{soon}</b>{/if}</p>
    {#if shown.true_minutes !== null}<p class="quiet"><Icon name="clock" />The clock changes, so it takes {length(shown.true_minutes)}</p>{/if}
    {#if details?.editable_rule}<p class="quiet"><Icon name="repeat" />{ruleWords(details.editable_rule, dayOf(on.start))}</p>{:else if event.repeats === "series"}<p class="quiet"><Icon name="repeat" />Repeats</p>{/if}
    {#each shown.elsewhere as other (other.of)}<p class="quiet"><Icon name="globe" />{other.of === "end" ? "Ends at " : ""}{clock(other.clock, h24)}{dayOf(other.clock) === dayOf(other.of === "start" ? on.start : on.endClock) ? "" : ` on ${dayName(dayOf(other.clock))}`} in {cityOf(other.zone)}</p>{/each}
    {#if event.state.is === "not_known_if_it_went_out"}<p class="quiet">Not known if the last change reached {shown.calendar?.name ?? "the calendar"}</p>{/if}
    {#if event.kind.is === "out_of_office"}<p class="row"><Icon name="away" /><span>{DECLINES[event.kind.declines]}{#if event.kind.message}<small class="words">“{event.kind.message}”</small>{/if}</span></p>{/if}
    {#if on.othersDeclined && !on.over}<p class="note">Everyone else said no</p>{/if}
    {#if on.call && !on.over}<div class="call"><a class={["button", on.startsIn <= 20 ? "button--primary" : "button--secondary"]} href={on.call.link} target="_blank" rel="noreferrer"><Icon name="video" />Join {on.call.name}</a>
      <button type="button" class="sign" aria-label="Copy the link" title="Copy the link" onclick={copy}><Icon name={copied ? "tick" : "copy"} /></button></div>{/if}
    {#each event.call?.phones ?? [] as phone (phone.number)}<p class="phone">Or call <a href={phoneLink(phone.number)}>{phone.number}</a>{#if phone.code}<span>Code {phone.code}</span>{/if}</p>{/each}
    {@render answer?.(shown)}
    {#if place}<p class="row"><Icon name="place" /><span>{@render text(place)}</span></p>{/if}
    {#if guests.length}<div class="row"><div class="guests">
      {#each guests as guest, index (index)}{@const name = guest.me ? "You" : guest.name ?? guest.contact_address ?? "Guest"}<p class:no={guest.answer === "no"}><Initials {name} size={22} /><span title={guest.contact_address}>{name}</span>{#if organizes(guest.contact_address)}<small>Organizer</small>{:else if guest.optional}<small>Optional</small>{/if}
        <em data-answer={guest.answer} title={ANSWERS[guest.answer]}>{#if guest.answer === "yes"}<Icon name="tick" />{:else if guest.answer === "no"}<Icon name="close" />{:else if guest.answer === "maybe"}Maybe{/if}<span class="said">{ANSWERS[guest.answer]}</span></em></p>{/each}
      {#if !details!.guest_list_complete}<small>There are more guests, and the organizer hides them</small>{/if}</div></div>
    {:else if details && !details.guest_list_complete}<p class="row"><Icon name="people" />The organizer hides the guests</p>{/if}
    {#if details?.notes}<div class="row"><Icon name="notes" /><div class="notes">{#each lines(details.notes) as line, index (index)}<p class:item={line.item}>{@render text(line.bits)}</p>{/each}</div></div>{/if}
    {#if details?.reminders_that_count.length}<p class="row"><Icon name="bell" />{details.reminders_that_count.map((one) => remindWords(one.minutes_before)).join(", ")}</p>{/if}
    {#if details?.visibility === "private"}<p class="row"><Icon name="eye" />Private</p>{/if}
    {#if event.details_hidden}<p class="quiet">This calendar shares only busy times</p>{/if}
  </div>
</div>

<style>
  .card { display:flex; flex-direction:column; min-height:0; max-height:inherit; outline:0; }
  .top { flex:none; display:flex; align-items:center; gap:2px; height:42px; padding:6px 8px 0 16px; cursor:grab; touch-action:none; } .top:active { cursor:grabbing; } .docked .top { cursor:default; padding-left:8px; }
  .space { flex:1; }
  .from { display:flex; align-items:center; gap:8px; color:var(--tone-tertiary); font-size:12.5px; } .from i { width:10px; height:10px; border-radius:3px; }
  .body { flex:1 1 auto; min-height:0; overflow:hidden auto; scrollbar-width:none; padding:4px 16px 16px; user-select:text; -webkit-user-select:text; } .docked .body { padding-inline:8px; }
  h2 { margin:0; color:var(--tone-strong); font-size:18px; font-weight:600; line-height:24px; letter-spacing:-.01em; overflow-wrap:anywhere; } h2.no { text-decoration:line-through; color:var(--tone-tertiary); }
  p { margin:0; }
  .when { margin-top:6px; color:var(--tone-primary); font-size:14px; line-height:20px; font-variant-numeric:tabular-nums; } .soon { margin-left:8px; padding:1px 7px; border-radius:6px; background:rgb(var(--lift-rgb) / 9%); color:var(--tone-strong); font-size:12px; font-weight:550; }
  .quiet { display:flex; align-items:center; gap:6px; margin-top:6px; color:var(--tone-tertiary); font-size:12.5px; line-height:18px; } .quiet :global(svg) { flex:none; width:13px; height:13px; }
  .call { display:flex; align-items:center; gap:4px; margin-top:14px; } .call .button { flex:1; justify-content:center; text-decoration:none; }
  .phone { display:flex; gap:6px; margin-top:8px; color:var(--tone-tertiary); font-size:12.5px; line-height:18px; } .phone a { color:var(--tone-primary); } .phone span { margin-left:auto; }
  .row { display:flex; align-items:flex-start; gap:12px; margin-top:14px; color:var(--tone-primary); font-size:13.5px; line-height:20px; overflow-wrap:anywhere; } .row > :global(svg) { flex:none; width:16px; height:16px; margin-top:2px; color:var(--tone-tertiary); } p.row a { color:inherit; }
  .guests { flex:1; display:grid; gap:6px; min-width:0; } .guests p { display:flex; align-items:center; gap:8px; line-height:22px; } .guests p.no > span { color:var(--tone-tertiary); text-decoration:line-through; } small { color:var(--tone-tertiary); font-size:12px; }
  em { margin-left:auto; display:flex; color:var(--tone-tertiary); font-size:12px; font-style:normal; } em :global(svg) { width:14px; height:14px; } em[data-answer="yes"] { color:var(--accent-done); } em[data-answer="no"] { color:var(--accent-error); } em[data-answer="waiting"]::before { content:""; width:6px; height:6px; margin:4px; border-radius:50%; box-shadow:inset 0 0 0 1.5px var(--tone-tertiary); }
  .said { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
  .notes { min-width:0; } .notes p { min-height:20px; } .notes .item { padding-left:14px; position:relative; } .notes .item::before { content:""; position:absolute; left:3px; top:9px; width:4px; height:4px; border-radius:50%; background:var(--tone-tertiary); } .notes a { color:var(--link-ink); } b { color:var(--tone-strong); font-weight:600; }
  .told, .note { margin:2px 0 12px; padding:10px 12px; border-radius:var(--radius-md); background:rgb(var(--lift-rgb) / 6%); color:var(--tone-strong); font-size:13.5px; line-height:20px; } .told { background:var(--error-surface); } .told div { display:flex; gap:4px; margin-top:8px; } .when ~ .note { margin:14px 0 0; } .words { display:block; margin-top:2px; line-height:18px; }
</style>
