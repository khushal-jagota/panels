<script lang="ts">
  import { visit } from "../../lib/pageMove/visit";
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
  const updateFaces = staffFaces((drawn) => { faces = drawn; });
  $effect(() => {
    const { data } = avatars;
    const ids = ["chief", ...managers.map(({ id }) => id)];
    if (data) updateFaces(data, ids);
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
      if (act === "open-staff") visit(workspaceAddress(value === "chief" ? { kind: "chief" } : { kind: "manager", id: value }));
    }
  }
</script>

<ActionButtons actions={page.actions}>
  {#snippet frame(runAction)}
    {#key page.file}
      <ReviewPageFrame file={page.file} charts={page.charts ?? []} {facts} onact={(press, trigger) => pressed(press, trigger, runAction)} {onstop}>
        {#snippet recipient()}
          {#if receivers.length > 1}
            <ChoiceMenu label="Message to" placement="top-end" variant="ghost" value={to.id} options={receivers.map(({ id, name }) => ({ value: id, label: name }))} onchange={(id) => { chosen = id; }} />
          {/if}
        {/snippet}
        {#snippet message()}
          {#if returnError}<ErrorLine error={returnError} />{/if}
          {#key to.id}<ReviewStaffMessage to={to} {onBusy} />{/key}
        {/snippet}
      </ReviewPageFrame>
    {/key}
  {/snippet}
</ActionButtons>
