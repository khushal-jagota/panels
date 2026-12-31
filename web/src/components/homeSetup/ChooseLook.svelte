<script lang="ts">
  /** The choices of the avatar editor, on the wall. The Boss in the chair shows them. */
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount } from "svelte";
  import { AVATAR_CHARACTERS, AVATAR_EYES, CHARACTERS_SHOWN, EYES_SHOWN, MANAGER_COLOURS, type AvatarColour } from "../../../../server/managers/logic/avatar";
  import { saveAvatar, setDraft, shownAvatar } from "../../lib/avatars/avatars.svelte";
  import { characterTone } from "../../lib/avatars/tone";
  import { canvasPixels, colourIndex, loadFelt, paintFelt, paintInTurn } from "../../lib/avatars/felt";
  import { AVATAR_COLOUR_NAMES, avatarLabel, BRIGHT_COLOURS } from "../../lib/avatars/labels";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";

  let { onback, onchosen }: { onback: () => void; onchosen: () => Promise<void> } = $props();

  const BOSS = { kind: "chief" } as const;
  const COLOURS: readonly AvatarColour[] = MANAGER_COLOURS;
  const TILE = 44;
  const source = createQuery(() => queries.avatars());
  const look = $derived(shownAvatar(source.data, BOSS));
  const chosen = $derived(look && { colour: look.colour as string, character: look.avatar.character as string, eyes: look.avatar.eyes as string });
  type Group = "colour" | "character" | "eyes";
  const groups: { name: Group; label: string; columns: number; keys: readonly string[] }[] = [
    { name: "colour", label: "Colour", columns: 7, keys: COLOURS },
    { name: "character", label: "Character", columns: 6, keys: CHARACTERS_SHOWN },
    { name: "eyes", label: "Eyes", columns: 6, keys: EYES_SHOWN },
  ];
  const nameOf = (group: Group, key: string) => group === "colour" ? AVATAR_COLOUR_NAMES[colourIndex(key)] : avatarLabel(key);

  function pick(change: Partial<Record<Group, string>>): void {
    if (!chosen) return;
    const next = { ...chosen, ...change };
    setDraft(BOSS, { avatar: { character: next.character, eyes: next.eyes }, colour: next.colour } as Parameters<typeof setDraft>[1]);
  }
  const other = (keys: readonly string[], not: string) => { const rest = keys.filter(key => key !== not); return rest[Math.floor(Math.random() * rest.length)]!; };
  function shuffle(): void {
    if (chosen) pick(Object.fromEntries(groups.map(group => [group.name, other(group.keys, chosen[group.name])])));
  }

  const canvases: Record<string, HTMLCanvasElement> = {};
  let artReady = $state(false);
  onMount(() => { void Promise.all(AVATAR_CHARACTERS.map(character => loadFelt(character))).then(() => { artReady = true; }, () => undefined); });
  $effect(() => {
    if (!artReady || !look) return;
    const now = { character: AVATAR_CHARACTERS.indexOf(look.avatar.character), eyes: AVATAR_EYES.indexOf(look.avatar.eyes), colour: colourIndex(look.colour), tone: characterTone() };
    return paintInTurn([
      ...AVATAR_CHARACTERS.map((key, character) => () => { paintFelt(canvases[key]!, TILE, "choice", { ...now, character }); }),
      ...AVATAR_EYES.map((key, eyes) => () => { paintFelt(canvases[key]!, TILE, "eyes", { ...now, eyes }); })
    ]);
  });

  function arrows(event: KeyboardEvent, group: typeof groups[number], index: number): void {
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -group.columns, ArrowDown: group.columns } as Record<string, number>)[event.key];
    if (step === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const at = (index + step + group.keys.length) % group.keys.length;
    pick({ [group.name]: group.keys[at] });
    (event.currentTarget as HTMLElement).parentElement!.querySelectorAll<HTMLElement>("button")[at]!.focus();
  }

  let continuing = $state(false);
  let problem = $state<string | null>(null);
  async function next(): Promise<void> {
    if (!look || !source.data) return;
    continuing = true;
    problem = null;
    try { await saveAvatar(BOSS, look, source.data.chief); await onchosen(); }
    catch (cause) { problem = cause instanceof Error ? cause.message : "The request did not succeed."; continuing = false; }
  }
</script>

<OfficeStep name="look" title="Choose a look for The Boss." {onback} wide>
  {#if chosen}
    <div class="look">
      {#each groups as group (group.name)}
        <div>
          <div class="words"><span>{group.label}</span><b>{nameOf(group.name, chosen[group.name])}</b></div>
          <div class="keys" data-group={group.name} style:--columns={group.columns} role="radiogroup" aria-label={group.label}>
            {#each group.keys as key, index (key)}
              {@const on = chosen[group.name] === key}
              <button type="button" role="radio" aria-checked={on} tabindex={on ? 0 : -1} aria-label={nameOf(group.name, key)} title={nameOf(group.name, key)}
                onclick={() => pick({ [group.name]: key })} onkeydown={event => arrows(event, group, index)}>
                {#if group.name === "colour"}<span class:bright={BRIGHT_COLOURS.includes(key)} style:background={`var(--${key}-fill)`}>{#if on}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10" /></svg>{/if}</span>
                {:else}<canvas bind:this={canvases[key]} width={canvasPixels(TILE)} height={canvasPixels(TILE)} aria-hidden="true"></canvas>{/if}
              </button>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
  {#snippet buttons()}
    <Button variant="primary" disabled={!look || continuing} onclick={() => void next()}>Continue</Button>
    <Button disabled={!look || continuing} onclick={shuffle}>Shuffle</Button>
    {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
  {/snippet}
</OfficeStep>

<style>
  .look { --tone-secondary: var(--office-card-secondary); display: grid; gap: 20px; max-width: 420px; box-sizing: border-box; padding: 18px 20px 20px; border-radius: 12px; background: var(--surface-1); }
  .words { display: flex; justify-content: space-between; margin-bottom: 8px; color: var(--tone-secondary); font: var(--weight-small) 13px/20px var(--font-ui); }
  b { color: var(--tone-primary); font-weight: var(--weight-small); }
  .keys { display: grid; grid-template-columns: repeat(var(--columns), minmax(0, 1fr)); gap: 4px; }
  .look button { display: grid; place-items: center; min-width: 0; height: 48px; padding: 0; border: 0; border-radius: 8px; background: none; box-shadow: none; cursor: pointer; }
  [data-group="colour"] button { height: 34px; }
  [data-group="eyes"] button { height: 42px; }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .look button:hover { background: var(--interaction-hover); } }
  .look [data-group]:not([data-group="colour"]) button[aria-checked="true"] { background: var(--surface-selected); }
  button span { display: grid; place-items: center; width: 24px; height: 24px; border-radius: var(--radius-pill); color: var(--media-overlay-text); }
  button span.bright { color: var(--felt-ink); }
  svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; }
  canvas { width: 44px; height: 44px; }
</style>
