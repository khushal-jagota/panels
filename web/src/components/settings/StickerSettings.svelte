<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { tick } from "svelte";
  import { shownAvatar, type Look } from "../../lib/avatars/avatars.svelte";
  import { avatarLabel } from "../../lib/avatars/labels";
  import { linkLabels } from "../../lib/markdownLinks";
  import { queries } from "../../lib/queryCatalogue";
  import { savePictures } from "../../lib/stickers/pictures";
  import { addSticker, copiesOf, fillSheet, MOST_DESIGNS, removeSticker, SHOP_LINK, stickerSheet, whoLooksLike } from "../../lib/stickers/sheet.svelte";
  import { stickerStaff } from "../../lib/stickers/staff.svelte";
  import AvatarEditor from "../avatars/AvatarEditor.svelte";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import StickerPicture from "./StickerPicture.svelte";

  const NUMBERS = ["", "", "two", "three", "four", "five"];
  const avatars = createQuery(() => queries.avatars());
  const people = stickerStaff();
  const looks = $derived(people.current.map((person) => person.look));
  $effect(() => { if (avatars.data) fillSheet(looks); });

  const stickers = $derived(stickerSheet.stickers ?? []);
  const shown = (id: string, look: Look) => shownAvatar(avatars.data, { kind: "sticker", id }) ?? look;
  const nameOf = (look: Look) => whoLooksLike(people.current, look)?.name ?? avatarLabel(look.avatar.character);

  let editing = $state<string | null>(null);
  let editor = $state<ReturnType<typeof AvatarEditor>>();
  const tiles: Record<string, HTMLButtonElement> = $state({});
  function press(id: string) {
    if (editing === id) editor?.cancel();
    else editing = id;
  }
  async function add() {
    const { id } = addSticker(looks);
    await tick();
    editing = id;
  }
  function closed(id: string, refocus: boolean) {
    if (editing === id) editing = null;
    if (refocus) tiles[id]?.focus({ preventScroll: true });
  }

  const sheet = $derived(JSON.stringify(stickers.map((one) => one.look)));
  let savedSheet = $state<string | null>(null);
  let saving = $state(false);
  let error = $state<unknown>(null);
  async function save() {
    saving = true;
    error = null;
    const saves = sheet;
    try {
      await savePictures(stickers.map((one) => $state.snapshot(one.look) as Look));
      savedSheet = saves;
    } catch (failure) { error = failure; }
    finally { saving = false; }
  }
</script>

<SettingsPage title="Order stickers">
  {#snippet meta()}Ten stickers, 100 mm each. Decal Empire in the UK prints them. The felt can look a little softer in print.{/snippet}
  <SettingsRead error={avatars.error} hasData={avatars.data !== undefined} onRetry={() => avatars.refetch()} loadingText="Loading your staff…" rows={2}>
    <ul class="sheet" data-sticker-sheet>
      {#each stickers as one, index (one.id)}
        {@const name = linkLabels(nameOf(one.look))}
        <li>
          <button type="button" class="sticker" bind:this={tiles[one.id]} aria-label={`Change ${name}`} aria-haspopup="dialog" aria-expanded={editing === one.id} onclick={() => press(one.id)}>
            <StickerPicture look={shown(one.id, one.look)} />
            <span class="name">{name}</span>
            <span class="copies">{copiesOf(index, stickers.length)} stickers</span>
          </button>
          {#if stickers.length > 1}
            <button type="button" class="take-off" aria-label={`Take off ${name}`} title="Take off" onclick={() => removeSticker(one.id)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          {/if}
        </li>
      {/each}
      {#if stickers.length < MOST_DESIGNS}
        <li><button type="button" class="sticker" onclick={() => void add()}>
          <span class="empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></span>
          <span class="name">Add one</span>
        </button></li>
      {/if}
    </ul>
    {#if error}<ErrorLine {error} />{/if}
    {#if savedSheet === sheet}
      <section class="shop" data-sticker-shop>
        <h2>The pictures are in your Downloads</h2>
        <ol>
          <li>Open the shop. Size, matte and ten stickers are already chosen. Matte glue is permanent, so choose gloss to peel them off later.</li>
          <li>Drop the pictures under “Upload Your Artwork”.</li>
          <li>Add to cart and pay.</li>
          <li>Approve the proof that the shop emails you. It prints only after that.</li>
        </ol>
        <div class="settings-actions">
          <Button variant="primary" href={SHOP_LINK} target="_blank" rel="noreferrer">Open the shop</Button>
          <Button variant="ghost" disabled={saving} onclick={() => void save()}>Save again</Button>
        </div>
      </section>
    {:else}
      <div class="save"><Button variant="primary" disabled={saving} aria-busy={saving} onclick={() => void save()}>{saving ? "Saving…" : stickers.length > 1 ? `Save the ${NUMBERS[stickers.length]} pictures` : "Save the picture"}</Button></div>
    {/if}
  </SettingsRead>
</SettingsPage>
<!-- One editor for each id, so its owner stays the same while it closes. -->
{#each editing === null ? [] : [editing] as id (id)}
  <AvatarEditor bind:this={editor} owner={{ kind: "sticker", id }} name="Change sticker" trigger={tiles[id]} staff={people.current} onClose={(_, refocus) => closed(id, refocus)} />
{/each}

<style>
  .sheet { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:var(--space-1); margin:0; padding:var(--space-3); list-style:none; background:var(--page-card-fill); box-shadow:var(--page-card-lift); border-radius:var(--page-card-radius); }
  .sheet li { position:relative; min-width:0; }
  .sticker { display:block; width:100%; padding:var(--space-2) var(--space-1); border:0; border-radius:var(--radius-md); background:none; font:inherit; text-align:center; cursor:pointer; --focus-offset:calc(-1 * var(--focus-width)); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .sticker:hover { background:var(--interaction-hover); } }
  .name, .copies { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .name { margin-top:var(--space-2); color:var(--tone-strong); font-size:var(--type-row); }
  .copies { color:var(--tone-tertiary); font-size:var(--type-small); }
  .empty { display:grid; place-items:center; width:100%; max-width:124px; aspect-ratio:1; margin:0 auto; color:var(--tone-tertiary); }
  .empty svg { width:var(--space-5); height:var(--space-5); }
  .take-off { position:absolute; top:var(--space-1); right:var(--space-1); display:grid; place-items:center; width:22px; height:22px; padding:0; border:0; border-radius:50%; background:var(--surface-input-hover); color:var(--tone-strong); cursor:pointer; opacity:0; transition:opacity var(--motion-fast); }
  .take-off svg { width:12px; height:12px; }
  li:hover .take-off, .take-off:focus-visible { opacity:1; }
  @media (hover:none), (max-width:720px) { .take-off { opacity:1; } }
  .save { display:flex; justify-content:flex-end; margin-top:var(--space-4); }
  .shop { margin-top:var(--space-4); padding:var(--space-4) var(--page-card-pad); background:var(--page-card-fill); box-shadow:var(--page-card-lift); border-radius:var(--page-card-radius); }
  .shop h2 { margin:0; font-size:var(--type-page-section); font-weight:var(--weight-page-section); color:var(--tone-strong); }
  .shop ol { margin:var(--space-2) 0 var(--space-4); padding-left:18px; color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); }
  @media (max-width:720px) { .sheet { grid-template-columns:repeat(2, minmax(0, 1fr)); } }
  @media (prefers-reduced-motion: reduce) { .take-off { transition:none; } }
</style>
