<script lang="ts">
  /** The final page that The Boss made, with its live facts and what a press on it does. */
  import { setContext } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import type { VirtualElement } from "@floating-ui/dom";
  import { REVIEW_PAGE_NAMES, type ReviewFinalPage } from "../../../../server/shared/reviewFinalPage";
  import { BUTTON_HOLDER, type ButtonHolder } from "../../lib/actionButtons/holder";
  import { navigationApplication } from "../../lib/navigation/application.svelte";
  import type { ReviewSummary } from "../../lib/navigation/contracts";
  import { pressedAction, type FrameAct } from "../../lib/proposalCard/frame";
  import { queries } from "../../lib/queryCatalogue";
  import type { ReviewPassAction } from "../../lib/review/pass";
  import type { WebReviewCard } from "../../lib/review/queue";
  import { reviewPageFacts, staffFaces } from "../../lib/reviewPage/facts";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ActionButtons from "../actionButtons/ActionButtons.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import ErrorLine from "../ErrorLine.svelte";
  import ReviewStaffMessage from "../ReviewStaffMessage.svelte";
  import ReviewPageFrame from "./ReviewPageFrame.svelte";

  let { page, summary, working, cards, returnError, reviewNew, reviewSkipped, onOpenCard, onReviewStaff, onBusy, onstop }: {
    page: ReviewFinalPage;
    summary: ReviewSummary;
    working: number | null;
    cards: readonly WebReviewCard[];
    returnError: unknown;
    reviewNew: ReviewPassAction | null;
    reviewSkipped: ReviewPassAction | null;
    onOpenCard: (key: string) => void;
    onReviewStaff: (id: string) => void;
    onBusy: (busy: boolean) => void;
    onstop: (why: string, fits: boolean) => void;
  } = $props();

  setContext<ButtonHolder>(BUTTON_HOLDER, { path: "/api/managers/chief/review-page", pressable: true });
  const navigation = navigationApplication();
  const managers = $derived(navigation?.selectors.effective
    ? navigation.presentationFor(navigation.selectors.effective).managers.filter(({ settled, archived_at }) => !settled && !archived_at) : []);
  const avatars = createQuery(() => queries.avatars());
  let faces = $state.raw<Record<string, string>>({});
  $effect(() => {
    const { data } = avatars;
    const ids = ["chief", ...managers.map(({ id }) => id)];
    if (data) void staffFaces(data, ids).then((drawn) => { faces = drawn; }).catch(() => undefined);
  });
  const facts = $derived(reviewPageFacts(summary, working, cards, managers, faces));

  const receivers = $derived.by(() => {
    const { message_to } = page;
    const named = message_to === "all" ? facts.staff : message_to.flatMap((id) => facts.staff.find((one) => one.id === id) ?? []);
    return named.length ? named : facts.staff.slice(0, 1);
  });
  let chosen = $state<string | null>(null);
  const to = $derived(receivers.find(({ id }) => id === chosen) ?? receivers[0]!);

  const returns = $derived<Record<string, ReviewPassAction | null>>({ "review-new": reviewNew, "review-skipped": reviewSkipped });
  function pressed(press: FrameAct, trigger: VirtualElement, runAction: (press: FrameAct, trigger: VirtualElement) => void): void {
    const { act, value } = press;
    if (!(act in REVIEW_PAGE_NAMES)) return runAction(press, trigger);
    const label = REVIEW_PAGE_NAMES[act as keyof typeof REVIEW_PAGE_NAMES];
    if (label && pressedAction([{ name: act, label }], press)) {
      if (!returns[act]?.disabled) returns[act]?.run();
    } else if (act === "open-card") onOpenCard(value);
    else if (facts.staff.some(({ id }) => id === value)) {
      if (act === "review-staff") onReviewStaff(value);
      if (act === "open-staff") location.hash = workspaceAddress(value === "chief" ? { kind: "chief" } : { kind: "manager", id: value });
    }
  }
</script>

{#snippet face(id: string)}
  {@const picture = facts.staff.find((one) => one.id === id)?.face}
  {#if picture}<img class="face" src={picture} alt="" />{/if}
{/snippet}

<ActionButtons actions={page.actions}>
  {#snippet frame(runAction)}
    {#key page.file}
      <ReviewPageFrame file={page.file} charts={page.charts ?? []} {facts} onact={(press, trigger) => pressed(press, trigger, runAction)} {onstop}>
        {#snippet message()}
          {#if returnError}<ErrorLine error={returnError} />{/if}
          <div class="message" data-review-page-message>
            {#if receivers.length > 1}
              <ChoiceMenu label="Message to" variant="ghost" value={to.id} options={receivers.map(({ id, name }) => ({ value: id, label: name }))} onchange={(id) => { chosen = id; }} icon={face} />
            {:else}<span class="only">{@render face(to.id)}{to.name}</span>{/if}
            <div class="box">{#key to.id}<ReviewStaffMessage to={to} {onBusy} />{/key}</div>
          </div>
        {/snippet}
      </ReviewPageFrame>
    {/key}
  {/snippet}
</ActionButtons>

<style>
  .message { display:flex; align-items:flex-end; width:100%; }
  .message > :global(.choice), .only { flex:none; max-width:40%; height:min(var(--box-line), 56px); padding-left:18px; }
  .only { display:flex; align-items:center; gap:var(--space-2); font-size:var(--type-ui); white-space:nowrap; }
  .box { flex:1; min-width:0; }
  .face { width:24px; height:24px; object-fit:contain; }
</style>
