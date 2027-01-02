<script lang="ts">
  import { isAppProtocol } from "../../server/shared/appAddress";
  import { visit } from "./lib/pageMove/visit";
  import { leavingManagers } from "./lib/managers/archive.svelte";
  import { createQuery } from "./lib/createQuery";
  import { queries } from "./lib/queryCatalogue";
  import { COMPACT_LAYOUT_MEDIA_QUERY } from "./lib/compactLayout";
  import LazyRegion from "./components/LazyRegion.svelte";
  import ErrorLine from "./components/ErrorLine.svelte";
  import { onDestroy, onMount, tick, untrack, type Snippet } from "svelte";
  import { decisions as decisionOutbox, returnedDecisions, returnedTicket, startDecisionSending, waitingDecisions } from "./lib/review/decision";
  import { leftBehindLine, waitingLine } from "./lib/review/decisionWords";
  import { returnSign } from "./lib/review/returnSign";
  import { startMessageSending } from "./lib/outbox/messageSender";
  import { selectMessageHome } from "./lib/outbox/storage";
  import { opensInPlace } from "./lib/workspaceRailInteraction";
  import { forgetReviewPlace } from "./lib/review/returnPlace";
  import { reviewSkips } from "./lib/review/skipStore.svelte";
  import { readMarks } from "./lib/review/readMarks.svelte";
  import { provideNavigationApplication } from "./lib/navigation/application.svelte";
  import { startChangeStream, stopChangeStream } from "./lib/changeStream";
  import { appTooOld } from "./lib/appTooOld";
  import { connectionStatus } from "./lib/liveSocket";
  import NewerAppPage from "./components/NewerAppPage.svelte";
  import { shownConnection } from "./lib/connectionSign";
  import { movedAddress, openMovedServer } from "./lib/serverMove";
  import { releaseState, observeRunningAppSha, requestReleaseReload, startReleaseMonitor, stopReleaseMonitor } from "./lib/releaseMonitor";
  import { parseReviewAddress, workspaceAddress, type WorkspaceAddress } from "./lib/workspaceAddress";
  import BoardRoute from "./routes/BoardRoute.svelte";
  import AddIPhone from "./components/AddIPhone.svelte";
  import { addIPhone, continueAddIPhone, offerIPhone } from "./lib/iphone/addIPhone.svelte";
  import { showStoppedCard } from "./lib/connections/stopped";
  import { offerMemory, SETUP_HREF } from "./lib/memory/memory";
  import { selfImprovingStaffIsShown } from "./lib/memory/shown";
  import { offerStickers, stickerOfferShown } from "./lib/stickers/offer";
  import { offerWrapped, openMonth } from "./lib/wrapped/month.svelte";
  import { agentProgramCard } from "./lib/updates/agentPrograms.svelte";
  import { homeMove, keptFolderCard, lostSignInCard, movingHomeCard, watchHomeMove } from "./lib/updates/movedFolder.svelte";
  import { releasePageCard } from "./lib/updates/releasePage.svelte";
  import { stories } from "../../server/sidebar/stories";
  import { storyTurn } from "./lib/sidebarStories";
  import { sidebarQueue, sidebarRequests, type SidebarCard } from "./lib/sidebarCards";
  import ConnectionLine from "./components/phone/ConnectionLine.svelte";
  import InstallSteps from "./components/phone/InstallSteps.svelte";
  import { keepStart } from "./lib/phone/savedStart";
  import { inviteToInstall, installSteps, offerNotifications, showWaiting } from "./lib/phone/installedApp.svelte";
  import { pushIsOn } from "./lib/pushSubscription";
  import ShellStatus from "./components/ShellStatus.svelte";
  import UpdatePause from "./components/UpdatePause.svelte";
  import UpdateCover from "./components/UpdateCover.svelte";
  import { picturesAskFirst } from "./lib/markdown/outsidePictures";
  import { forgetHtml } from "./lib/proposalCard/filedHtml";
  import UpdateConfirm from "./components/UpdateConfirm.svelte";
  import LinkHover from "./components/LinkHover.svelte";
  import { startPagesAhead } from "./lib/pagesAhead";
  import CloudSetupSheet from "./components/cloud/CloudSetupSheet.svelte";
  import ConnectSheet from "./components/connections/ConnectSheet.svelte";
  import { queryClient } from "./lib/queryClient";
  import { changesView, previewView, reviewView, settingsView } from "./lib/pageReads";
  import ReviewAhead from "./components/ReviewAhead.svelte";
  import SignInSheetHost from "./components/settings/SignInSheetHost.svelte";
  import { observeUpdateAdmission, updatePause } from "./lib/updates/writePause";
  import { updateRoute } from "./lib/updates/route";
  import { replacingScreens, startUpdateHandoff, recoverUpdateWrites } from "./lib/updates/handoff";
  import { RETRY_POLL_MS } from "../../desktop/src/updates/retry";
  import { atUpdateDeadline } from "./lib/updates/deadline";
  import { UPDATE_DONE_HOLD_MS, UPDATE_RECOVERY_POLL_MS } from "./lib/updates/config";
  import { movedServerCard, updateCard, updateConfirmationUntil, updateNeedsPolling, updatePresentation, updateSuccess } from "./lib/updates/logic/presentation";
  import { updateActionErrorText, updateActionPlace, updateErrorStays, type UpdateActionError, type UpdateActionPlace } from "./lib/updates/logic/actionError";
  import { performUpdateAction, settleUpdateStarting, updateAccepted, updatePressedAt, updateStarting } from "./lib/updates/api";
  import { readUpdateSession, saveUpdateSession, startingUpdateProgress, updateCoverView } from "./lib/updates/cover";
  import type { UpdateStatus } from "./lib/updates/contracts";
  import { mutateJson } from "./lib/mutate";
  import { savedSessionOnScreen } from "./lib/savedSession";

  import { currentPage, followPages } from "./lib/pageMove/window";
  import { cycleRailFocus } from "./lib/railFocus.svelte";
  import { returnPlace, reviewReturnPlace } from "./lib/pageMove/returnPlace";
  import { settingsHref, type SettingsSection } from "./lib/settings/address";
  import { installKeyboardLayer, keyboardOverlay, registerShortcut } from "./lib/keyboard/layer.svelte";
  import { isTextBox } from "./lib/keyboard/shortcuts";
  import { pageBox, pressDecision } from "./lib/keyboard/pageBox";
  import { scrollPage } from "./lib/keyboard/scrollPage";
  import { enterSidebar } from "./lib/keyboard/sidebar";
  import HeldKeys from "./components/keyboard/HeldKeys.svelte";
  import { stageSidebar, toggleStageSidebar, wideLayout } from "./lib/stage/frame.svelte";
  import CommandMenu from "./components/keyboard/CommandMenu.svelte";
  import ShortcutSheet from "./components/keyboard/ShortcutSheet.svelte";
  import Tooltip from "./components/Tooltip.svelte";
  import SettingsSectionList from "./components/settings/SettingsSectionList.svelte";
  import { closeSidebar, phonePlace, startPhoneTravel } from "./lib/pageMove/travel.svelte";
  import { computer, linuxDesktop } from "./desktop/computer";
  import { desktopBridge } from "./desktop/bridge";
  import { answerCapture } from "./lib/capture/send";
  import { capturePeople } from "./lib/capture/people";
  import { offerPointing, warnAboutKeys } from "./lib/capture/offer";
  import { followCaptureKeys } from "./lib/capture/keys.svelte";
  import { blockPointing } from "./lib/capture/pointing.svelte";
  import PointWindow from "./components/capture/PointWindow.svelte";
  import AgentInstallCard from "./components/homeSetup/AgentInstallCard.svelte";
  import { officeLater } from "./lib/homeSetup/officeLater.svelte";
  import { joinedMachine } from "./lib/homeSetup/address";
  import DeviceRemovedCover from "./components/DeviceRemovedCover.svelte";
  import { memoryCards } from "./lib/review/memoryCards";
  import { browserRemoved } from "./lib/deviceRemoval";
  // Capture shortcuts before bubble listeners. Inert does not stop window listeners.
  const blockUpdateKeys = (event: KeyboardEvent): void => {
    if (!shellBlocked) return;
    if (!(event.target instanceof Element && event.target.closest("[data-update-cover], [data-newer-app]"))) event.preventDefault();
    event.stopImmediatePropagation();
  };
  onMount(() => {
    window.addEventListener("keydown", blockUpdateKeys, true);
    return () => window.removeEventListener("keydown", blockUpdateKeys, true);
  });
  onMount(startPagesAhead);
  const navigation = provideNavigationApplication();
  let displayed = $state.raw<import("./lib/navigation/knowledge").EffectiveNavigationView | null>(null);
  $effect(() => { const view = navigation.selectors.effective; if (view) displayed = view; });
  $effect(() => {
    const view = navigation.selectors.effective;
    if (!view) return;
    selectMessageHome(view.publication.authority.permit.scope);
    if (!view.runtimeCurrent) return;
    for (const outbox of [decisionOutbox, readMarks, reviewSkips]) outbox.sendTo(view.publication.authority.permit.scope);
  });
  // The first page and the sidebar read before the cards of Review.
  let startRead = $state(false);
  const sidebarRead = $derived(navigation.selectors.effective?.runtimeCurrent === true);
  $effect(() => {
    if (!sidebarRead || startRead) return;
    const look = () => { if (queryClient.isFetching() === 0) startRead = true; };
    look();
    // A query can start while a page draws, when no state can change.
    return queryClient.getQueryCache().subscribe(() => queueMicrotask(look));
  });
  const presented = $derived(displayed ? navigation.presentationFor(displayed) : null);
  // The server's Review count, less the cards that left with a decision the server does not have yet.
  // The queue's own window holds the same members.
  let reviewCount = $derived.by(() => {
    const decided = new Set($waitingDecisions.map(decision => decision.ticketId));
    const left = [...decided].filter(id => {
      const ticket = presented?.ticketsById.get(id);
      return ticket?.awaiting_approval && !ticket.conversation_signal?.message_for_owner && ticket.group !== "awaiting_answer";
    });
    const archiving = presented?.messages.filter(message => message.kind === "manager" && leavingManagers.has(message.id)).length ?? 0;
    return Math.max(0, (presented?.globalCounts?.review ?? 0) - left.length - archiving) + $memoryCards;
  });

  // A server receipt can predate the Mac restart, or a dismissed failure.
  let desktopResult = $state.raw<import("../../desktop/src/updates/contracts").DesktopUpdateResult | null>();
  void Promise.resolve(desktopBridge()?.desktopUpdateResult?.() ?? null)
    .then(value => { desktopResult = value; }).catch(() => {});
  const initialUpdateSession = readUpdateSession();
  let updateSession = $state.raw(initialUpdateSession);
  // One instant for the start, so a done hold that this check keeps is still kept by the cover.
  const mountedAt = Date.now();
  const startedCovered = !!startingUpdateProgress(initialUpdateSession, mountedAt);
  let coverOnScreen = $state(startedCovered);
  // A cover that the page starts with is already on screen: its frame does not fade in again.
  let coverBoot = $state(startedCovered);
  const pausedForPolling = $derived($updatePause.blocked || !!updateSession.progress);
  // The address of a step gives way to the page under the setup, so its machine is read first.
  let setupMachine = $state(joinedMachine(window.location.hash));
  const homeSetup = createQuery(() => queries.homeSetup());
  const setupStep = $derived(homeSetup.data?.unfinished_step ?? null);
  const setupOpen = $derived(setupStep !== null || homeSetup.data !== undefined && setupMachine !== null);
  const officeOpen = $derived(setupOpen || officeLater.step !== null);
  let HomeSetup = $state.raw<typeof import("./components/homeSetup/HomeSetup.svelte").default>();
  $effect(() => {
    if (setupOpen) void import("./components/homeSetup/HomeSetup.svelte").then(module => { HomeSetup = module.default; });
    else if (!homeSetup.isPending) document.documentElement.removeAttribute("data-office-opens");
  });
  let updateClock = $state(mountedAt);
  const waitingForRetry = $derived((updateSession.retryWait?.until ?? 0) > updateClock);
  const updates = createQuery(() => {
    // The status follows its revision: the server announces discovery, a new attempt, and an
    // attempt that another client started. While an update runs, or the page is paused, the
    // change signal can pause with the server, so the read polls until that ends.
    const pressed = $updateStarting !== null, paused = pausedForPolling;
    const waiting = waitingForRetry;
    return { ...queries.updates(),
      refetchInterval: (query: {state: {data?: {body: import("./lib/updates/contracts").UpdateStatus}}}) =>
        waiting ? RETRY_POLL_MS : updateNeedsPolling(query.state.data?.body, pressed, paused) ? UPDATE_RECOVERY_POLL_MS : false,
      refetchIntervalInBackground: true, retry: false };
  });
  $effect(() => {
    const status = updates.data;
    updates.dataUpdatedAt;
    observeRunningAppSha(status?.app_sha ?? null);
    settleUpdateStarting(status, updates.dataUpdatedAt);
    updateClock = Date.now();
    const resume = observeUpdateAdmission(status, $releaseState.pageBehindServer, $replacingScreens);
    if (resume === "reload") requestReleaseReload();
    else if (resume === "recover") void recoverUpdateWrites(status!.app_sha);
  });
  $effect(() => {
    const deadline = Date.parse(updates.data?.deadline_at ?? $updateAccepted?.deadline_at ?? updateSession.progress?.deadlineAt ?? "");
    const expires = updateConfirmationUntil(updateSession.success);
    const doneAt = updateSession.progress?.doneAt;
    const handBack = doneAt != null ? doneAt + UPDATE_DONE_HOLD_MS : null;
    // A hold that ended before this ran hands back at once.
    const cancelHandBack = handBack !== null ? atUpdateDeadline(handBack, () => { updateClock = Date.now(); }) : undefined;
    const cancelDeadline = Number.isFinite(deadline) && deadline > Date.now()
      ? atUpdateDeadline(deadline, () => { updateClock = Date.now(); }) : undefined;
    const cancelExpiry = expires !== null && expires > Date.now()
      ? atUpdateDeadline(expires, () => { updateClock = Date.now(); }) : undefined;
    return () => { cancelDeadline?.(); cancelExpiry?.(); cancelHandBack?.(); };
  });
  $effect(() => {
    const until = updateSession.retryWait?.until;
    if (until && waitingForRetry) return atUpdateDeadline(until, () => { updateClock = Date.now(); });
  });
  const cover = $derived(updateCoverView({
    status: updates.data, connection: $connectionStatus, starting: $updateStarting !== null,
    accepted: $updateAccepted, pause: $updatePause.reason, behind: $releaseState.pageBehindServer,
    session: updateSession, now: updateClock, pressedAt: $updatePressedAt,
  }));
  // An update that runs has its own page.
  const needsNewerApp = $derived($appTooOld && !!desktopBridge() && !coverOnScreen && !cover);
  const shellBlocked = $derived($updatePause.blocked || coverOnScreen || !!cover || needsNewerApp);
  $effect(() => {
    const view = cover;
    const status = updates.data;
    const previous = untrack(() => updateSession);
    const running = status?.attempt?.state === "preparing" || status?.attempt?.state === "installing";
    const progress = view && view.phase !== "failed" ? {
      deadlineAt: status?.deadline_at ?? $updateAccepted?.deadline_at ?? previous.progress?.deadlineAt ?? null,
      view,
      startedAt: view.startedAt ?? previous.progress?.startedAt ?? null,
      step: (running ? status.attempt!.step : null) ?? previous.progress?.step ?? null,
      // Keep the original deadline while a reload checks a saved browser success.
      doneAt: !status ? previous.progress?.doneAt : view.phase === "done" ? previous.progress?.doneAt ?? Date.now() : null,
    } : null;
    const observedAttempt = $updateAccepted?.attempt_id ??
      (status?.attempt?.state === "preparing" || status?.attempt?.state === "installing"
        ? status.attempt.attempt_id : previous.observedAttempt);
    const success = desktopResult === undefined ? previous.success :
      updateSuccess(status, previous.success, observedAttempt, Date.now(), !!view || coverOnScreen, desktopResult);
    const continued = status && status.attempt?.attempt_id !== previous.continued ? null : previous.continued;
    const retryWait = view?.retryUntil !== undefined && status?.attempt
      ? { attempt: status.attempt.attempt_id, until: view.retryUntil } : undefined;
    const next = { progress, observedAttempt, success, continued, retryWait };
    if (JSON.stringify(next) !== JSON.stringify(previous)) updateSession = next;
    if (view) {
      coverOnScreen = true;
      confirmDialog?.close();
    }
  });
  $effect(() => saveUpdateSession(updateSession));
  let confirmDialog: UpdateConfirm;
  let macAvailable = $state(false);
  /** Null until a Linux app says it. */
  let canUpdateApp = $state(linuxDesktop ? null : true);
  /** A shell from this version on keeps a picture of the screen for the confirm, and its update
   *  page can retry a failed update. Older shells lack the call. */
  const shellKeepsPicture = () =>
    typeof (desktopBridge() as { desktopUpdatePage?: unknown } | undefined)?.desktopUpdatePage === "function";
  /** In the desktop app, the bundled update page confirms and runs the update. False in a browser. */
  async function openUpdatePage(): Promise<boolean> {
    const place = updatePlace;
    updateError = null;
    const route = await updateRoute(desktopBridge());
    // A failed bridge call stays in the desktop app. Pressing Update again asks the bridge again.
    if (route === "bridge_failed") {
      showUpdateError(place, `Regular Staff could not open the ${computer} update. Try again.`);
      return true;
    }
    if (route === "web") return false;
    // A shell that keeps a picture of the screen for the confirm saves the screens itself, after
    // the picture. An older shell expects them saved before the page leaves.
    if (!shellKeepsPicture() && await window.__regularStaffPrepareScreenReplacement?.() === false) {
      showUpdateError(place, "Regular Staff could not save the current screen for the update. Try again.");
      return true;
    }
    location.assign(`${location.protocol}//update/`);
    return true;
  }
  async function openUpdate(): Promise<void> {
    const place = updatePlace;
    if (await openUpdatePage() || !updates.data) return;
    confirmed = { action: "install", place };
    void confirmDialog.open(updates.data);
  }
  /** Install opens the confirm. So does Try again on the card, and it then retries. In the Mac
   *  app the update page confirms it, when the shell's update page can retry a failed update. */
  let confirmed: { action: "install" | "retry"; place: UpdateActionPlace | null } = { action: "install", place: null };
  async function retryFromCard(action: "retry" | "retry_machines"): Promise<void> {
    const place = updatePlace;
    if (action !== "retry") return void runUpdate(action);
    if (shellKeepsPicture() && await openUpdatePage()) return;
    if (!updates.data) return;
    confirmed = { action: "retry", place };
    void confirmDialog.open(updates.data);
  }
  // The Mac app's own version, for the Updated card. A browser has none to name.
  let desktopVersion = $state<string | null>(null);
  void Promise.resolve(desktopBridge()?.liveConnection?.() ?? null)
    .then(connection => { desktopVersion = connection?.identity.version ?? null; }).catch(() => {});
  let updateError = $state.raw<UpdateActionError | null>(null);
  function showUpdateError(place: UpdateActionPlace | null, text: string | null): void {
    updateError = place && text ? { ...place, text } : null;
  }
  async function runUpdate(action: "install" | "retry" | "retry_machines", status = updates.data, place = updatePlace): Promise<void> {
    if (!status) return;
    updateError = null;
    try { await performUpdateAction(status, { action }); }
    catch (cause) { showUpdateError(place, updateActionErrorText(cause)); }
  }
  function continueAfterFailure(): void {
    updateError = null;
    updateSession = { ...updateSession, continued: updates.data?.attempt?.attempt_id ?? null };
  }
  const update = $derived(updatePresentation({ status: updates.data, connection: $shownConnection,
    pageIsBehind: $releaseState.pageBehindServer, covered: !!cover || coverOnScreen,
    macAvailable, appTooOld: $appTooOld, success: desktopResult === undefined ? null : updateSession.success, now: updateClock }));
  const updatePlace = $derived(updateActionPlace(updates.data, update.state, !!cover || coverOnScreen));
  $effect(() => { if (updateError && !updateErrorStays(updateError, updatePlace)) updateError = null; });
  const isConnected = $derived($connectionStatus === "connected");
  $effect(() => { if (isConnected) updateError = null; });
  let foreground = $state(typeof document !== "undefined" && !document.hidden);
  const sidebar = sidebarQueue();
  const sidebarVisible = $derived(foreground && (wideLayout.current ? !stageSidebar.hidden : phonePlace.layer === "sidebar"));
  $effect(() => {
    if (sidebarVisible) untrack(() => sidebar.activity(true, () => false));
  });
  onDestroy(sidebar.destroy);
  let iPhoneOffered = $state(false);
  let stickersOffered = false;
  // The first step on screen keeps the place until the next start, so the stickers wait for the iPhone's answer.
  $effect(() => {
    if (!iPhoneOffered || !presented || stickersOffered || !wideLayout.current) return;
    stickersOffered = true;
    offerStickers(presented.managers.filter(manager => !manager.settled), sidebar.dismiss);
  });
  $effect(() => stickerOfferShown($sidebar));
  $effect(() => { if (phonePlace.on) { inviteToInstall(closeSidebar); offerNotifications($pushIsOn); } });
  // The page and the sidebar come first.
  $effect(() => { if (startRead) void keepStart().catch((error) => console.warn("The app was not saved for a start with no connection:", error)); });
  // A count from a saved session can be old.
  $effect(() => { if (phonePlace.on && navigation.selectors.effective?.runtimeCurrent) showWaiting(reviewCount); });
  const asksFirst = createQuery(() => queries.agentAsksFirst());
  $effect(() => { if (asksFirst.data) { picturesAskFirst(asksFirst.data.asks_first); forgetHtml(); } });
  const connections = createQuery(() => queries.connections());
  $effect(() => { if (connections.data) showStoppedCard(connections.data.accounts); });
  // The iPhone's step goes first, for the same reason.
  const memory = createQuery(() => ({ ...queries.memory(), enabled: iPhoneOffered && !!presented && $selfImprovingStaffIsShown === true }));
  $effect(() => offerMemory(memory.data, memorySetupOpen));
  const wrapped = createQuery(() => ({ ...queries.wrapped(), enabled: iPhoneOffered && !!presented }));
  $effect(() => offerWrapped(wrapped.data));
  // Wait for every source before rotating offers. Problems and setup never wait.
  const answered = (query: { isSuccess: boolean; failureCount: number }) => query.isSuccess || query.failureCount > 0;
  let othersAnswered = $state(false);
  $effect(() => {
    // The query library reports only the fields that were read before they changed, so read both from the start.
    const wrap = answered(wrapped), staff = answered(memory), services = answered(connections), version = answered(updates);
    // A failed question that runs again counts as open, and must not take the card away.
    if (iPhoneOffered && presented && services && version && wrap && ($selfImprovingStaffIsShown === false || staff)) othersAnswered = true;
  });
  $effect(() => offerPointing(wideLayout.current));
  blockPointing(() => shellBlocked || officeOpen);
  onDestroy(startPhoneTravel());
  let route = $state(currentPage());
  let reviewTicket = $state<string | null>(null);
  /** The story reader and memory setup use the whole pane. */
  const storyOpen = $derived(route.name === "settings" && route.params.section === "stories" && !!route.params.detail);
  const memorySetupOpen = $derived(route.hash === SETUP_HREF);
  const ticketPage = $derived(route.workspace?.selection.kind === "ticket" ? route.workspace.selection.id : null);
  const avatars = createQuery(() => queries.avatars());
  const staffToShow = () => capturePeople(presented, route.workspace?.selection ?? null, avatars.data);
  onMount(() => followCaptureKeys(warnAboutKeys));
  onMount(() => desktopBridge()?.onCapture?.(request =>
    answerCapture(request, () => sidebarRead ? staffToShow() : [])));
  let connectionCard: SidebarCard | null = null;
  /** Review shows this Ticket's card. `at` makes each press a new request. */
  let reviewRequest = $state.raw<{ ticketId: string; at: number } | null>(null);
  let signDraws = $state(0);
  const decisions = returnSign(async (decision, inReview) => {
    const { ticketId } = decision;
    if (!inReview && await returnedTicket(decision) === "deleted") return;
    if (inReview) reviewRequest = { ticketId, at: Date.now() };
    visit(inReview ? "#/review" : workspaceAddress({ kind: "ticket", id: ticketId }));
  }, () => { signDraws += 1; });
  /** The sidebar view leaves out Tickets past its row limit, blocked ones and those of settled Managers. */
  function waitsForDecision(ticketId: string): boolean | "not_shown" | null {
    if (!navigation.selectors.effective?.runtimeCurrent) return null;
    const ticket = presented?.ticketsById.get(ticketId);
    return ticket ? ticket.awaiting_approval || ticket.awaiting_agent_approval : "not_shown";
  }
  $effect(() => { if (update.state === "unreachable") return watchHomeMove(); });
  $effect(() => {
    const cards: SidebarCard[] = [];
    const state = update.state;
    const health = navigation.state.health?.state ?? ($savedSessionOnScreen ? "saved_session" : null);
    if (state === "unreachable" || state === "offline") {
      connectionCard = movingHomeCard(updateCard(state, updates.data));
      const address = $movedAddress;
      if (address && state === "unreachable") connectionCard = movedServerCard(() => openMovedServer(address), $waitingDecisions.length ? leftBehindLine($waitingDecisions) : null);
      else if ($waitingDecisions.length && !homeMove.now) connectionCard.line = waitingLine($waitingDecisions);
      decisions.dropped($waitingDecisions);
    } else if (shellBlocked || (state && state !== "check_unavailable")) {
      connectionCard = null;
    } else if ($shownConnection === "connected") {
      signDraws;
      connectionCard = decisions.card(connectionCard, updateCard("unreachable", updates.data), {
        waiting: $waitingDecisions, returned: $returnedDecisions, waits: waitsForDecision, review: reviewTicket, page: ticketPage,
      });
    }
    if (connectionCard) cards.push(connectionCard);
    const programs = agentProgramCard(updates.data);
    const lost = lostSignInCard(updates.data);
    for (const card of [lost, programs])
      if (card && !(route.name === "settings" && route.params.section === "backends")) cards.push(card);
    const kept = keptFolderCard(updates.data);
    if (kept) cards.push(kept);
    const news = releasePageCard(updates.data, state);
    if (news) cards.push(news);
    else if (state && state !== "offline" && state !== "unreachable") cards.push(updateCard(state, updates.data, desktopVersion, $updateStarting !== null));
    if (health) cards.push({ id: "navigation", kind: "notice", size: "slim", health,
      title: health === "saved_session" ? "Showing the last session" : `Navigation ${health}` });
    const wide = wideLayout.current;
    const visible = sidebarVisible && !shellBlocked && !officeOpen && !openMonth.month;
    const managers = stories.length ? presented?.managers.filter(manager => !manager.settled).length ?? 0 : 0;
    sidebar.show(shellBlocked ? [] : [...cards, ...Object.values($sidebarRequests)],
      othersAnswered && visible && sidebarRead, stories.length ? hasOffer => storyTurn(managers, wide, hasOffer, sidebar.dismiss) : undefined);
  });
  let reviewSelection = $state(0);
  const routeModule = $derived.by(() => {
    switch (route.name) {
      case "review": return reviewView();
      case "settings": return settingsView();
      case "what-has-changed": return changesView();
      case "preview": return previewView();
      default: return null;
    }
  });
  let routeShape = $derived(route.name === "review" ? "block" as const : "document" as const);

  function selectReview(event: MouseEvent): void {
    if (!opensInPlace(event)) return;
    if (route.name !== "review") {
      forgetReviewPlace();
      return;
    }
    event.preventDefault();
    closeSidebar();
    reviewSelection += 1;
  }
  const emptyAddress: WorkspaceAddress = { selection: { kind: "none" }, openFile: null };
  let workspaceRouteAddress = $derived(route.workspace ?? emptyAddress);
  let settingsSection = $derived(route.name === "settings" ? route.params.section as SettingsSection : null);
  // The wide layout's places sit in the sidebar's bottom card.
  const desktopFoot = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-stage-bottom-row]");
  let lastNavigationFocus: HTMLElement | null = null;
  function onWindowFocusIn(event: FocusEvent): void {
    const element = event.target as HTMLElement;
    if (element === document.body) return;
    lastNavigationFocus = desktopFoot()?.contains(element) ? element : null;
  }

  function sidebarActivity(event: Event): void {
    // A click that brings the app to the front must still reach the card under the pointer.
    sidebar.activity(event.type === "focus", () =>
      (event.target instanceof Element && !!event.target.closest("[data-shell-status]")) ||
      !!document.querySelector("[data-shell-status]:is(:hover, :focus-within)"));
  }

  function onWindowPointerDown(event: PointerEvent): void {
    sidebarActivity(event);
    const target = event.target as Node;
    if (!desktopFoot()?.contains(target)) lastNavigationFocus = null;
  }

  // The keys that work on every page. Pages register their own (lib/keyboard/layer.svelte.ts).
  function toggleOverlay(name: "commands" | "sheet"): void {
    if (officeOpen) return;
    keyboardOverlay.open = keyboardOverlay.open === name ? null : name;
  }
  onMount(() => {
    const stops = [
      installKeyboardLayer(),
      registerShortcut({ id: "commands", run: () => toggleOverlay("commands") }),
      registerShortcut({ id: "sheet", run: () => toggleOverlay("sheet") }),
      // Review, and pressed on Review, back to where the owner was.
      registerShortcut({ id: "review", run: () => { visit(route.name === "review" ? reviewReturnPlace() : "#/review"); } }),
      registerShortcut({ id: "usage", run: () => { visit(settingsHref("usage")); } }),
      registerShortcut({ id: "settings", run: () => { visit(settingsSection !== null ? returnPlace() : settingsHref(null)); } }),
      registerShortcut({ id: "sidebar", available: () => wideLayout.current, run: toggleStageSidebar }),
      registerShortcut({ id: "focus", run: cycleRailFocus }),
      registerShortcut({ id: "box", available: () => route.name !== "review" && pageBox() !== null, run: () => pageBox()?.focus({ preventScroll: true }) }),
      registerShortcut({ id: "previous", available: () => wideLayout.current && route.name !== "review", run: () => { enterSidebar(); } }),
      ...(["approve", "sendBack"] as const).map((id) => {
        // Review has its own. On a task page the keys work on the proposal that waits there.
        const target = (from: Element | null): HTMLButtonElement | null => {
          if (route.name === "review" || document.querySelector('[data-accept][aria-expanded="true"]')) return null;
          const button = document.querySelector<HTMLButtonElement>(`[data-page-frame] [data-decision-row] ${id === "approve" ? "[data-accept]" : "[data-send-back]"}:not(:disabled)`);
          if (!button?.getClientRects().length || button.closest("[inert]")) return null;
          return isTextBox(from) && !button.closest("[data-proposal-id]")?.contains(from) ? null : button;
        };
        return registerShortcut({ id, target, available: (from) => target(from) !== null, run: (from) => { const button = target(from); if (button) pressDecision(button); } });
      }),
      registerShortcut({ id: "down", run: () => { scrollPage("ArrowDown"); } }),
      registerShortcut({ id: "up", run: () => { scrollPage("ArrowUp"); } }),
    ];
    return () => { for (const stop of stops) stop(); };
  });

  onMount(() => { void continueAddIPhone(); void offerIPhone().finally(() => { iPhoneOffered = true; }); });
  onMount(() => {
    const stopHandoff = startUpdateHandoff();
    const bridge = desktopBridge();
    if (linuxDesktop) void bridge?.supportsDesktopUpdate?.().catch(() => false).then(value => { canUpdateApp = value; });
    let macOfferTimer: number | undefined;
    if (isAppProtocol(location.protocol) && location.host === "app" && bridge?.macUpdateAvailable) {
      const readMacOffer = () => { void bridge.macUpdateAvailable().then(value => { macAvailable = value; }).catch(() => {}); };
      readMacOffer();
      macOfferTimer = window.setInterval(readMacOffer, 2_000);
    }
    const stopOutbox = [startMessageSending(), startDecisionSending(), readMarks.start(), reviewSkips.start()];
    const media = window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY);
    const syncCompact = () => {
      const activeElement = document.activeElement as HTMLElement | null;
      // Hiding a focused control can blur it before the media change is delivered.
      const focused = activeElement === document.body ? lastNavigationFocus : activeElement;
      if (focused && desktopFoot()?.contains(focused)) void tick().then(() => {
        (media.matches ? document.querySelector<HTMLElement>("[data-phone-top-button]") : focused)?.focus({ preventScroll: true });
      });
    };
    media.addEventListener("change", syncCompact);
    const stopPages = followPages((next) => {
      setupMachine = joinedMachine(window.location.hash) ?? setupMachine;
      route = next;
      // "Open it" is for one visit. The next one opens where the owner left Review.
      if (route.name !== "review") reviewRequest = null;
    });
    const updateFailed = (event: Event) => {
      // The app says it itself if nobody prevents that.
      event.preventDefault();
      showUpdateError(updatePlace, `Regular Staff could not open the ${computer} update. Try again.`);
    };
    window.addEventListener("regular-staff-update-open-failed", updateFailed);
    startChangeStream();
    startReleaseMonitor();
    return () => {
      window.clearInterval(macOfferTimer);
      stopHandoff();
      for (const stop of stopOutbox) stop();
      media.removeEventListener("change", syncCompact);
      window.removeEventListener("regular-staff-update-open-failed", updateFailed);
      stopPages();
      stopChangeStream();
      stopReleaseMonitor();
    };
  });
</script>

<svelte:window onfocus={sidebarActivity} onkeydown={sidebarActivity} onpointerdown={onWindowPointerDown} onfocusin={onWindowFocusIn} />

<svelte:document onvisibilitychange={() => foreground = !document.hidden} />
<div class="shell" inert={shellBlocked || officeOpen} aria-busy={shellBlocked}>
  <ConnectionLine />
  <main class="shell-content">
    <BoardRoute address={workspaceRouteAddress} place={route.hash} externalPane={route.name === "workspace" ? undefined : destinationPane} {railStatus}
      {reviewCount} unreachable={update.state === "unreachable" || update.state === "offline"} onReview={route.name === "review"} {selectReview} {settingsSection} />
  </main>
</div>

{#if setupOpen && HomeSetup}<HomeSetup unfinishedStep={setupStep} joinedMachine={setupMachine} onjoined={() => { setupMachine = null; }} />{/if}
{#if officeLater.step !== null}{#await import("./components/homeSetup/OfficeLater.svelte") then later}<later.default />{/await}{/if}
<AgentInstallCard />
<UpdatePause covered={!!cover || coverOnScreen || needsNewerApp} />
{#if needsNewerApp && canUpdateApp !== null}<NewerAppPage canUpdate={canUpdateApp} openUpdatePage={openUpdate} error={updateError?.text} />{/if}
{#if $browserRemoved}<DeviceRemovedCover />{/if}
{#if addIPhone.phase !== "closed"}<AddIPhone />{/if}
{#if openMonth.month !== null}{#key openMonth.month}{#await import("./components/WrappedMonth.svelte") then page}<page.default month={openMonth.month} />{/await}{/key}{/if}
{#if installSteps.open}<InstallSteps onclose={() => installSteps.open = false} />{/if}
<UpdateConfirm bind:this={confirmDialog} onconfirm={(status) => { if (status) void runUpdate(confirmed.action, status, confirmed.place); }} />
<UpdateCover view={cover} boot={coverBoot} error={updateError?.card === "cover" ? updateError.text : null} onretry={() => void runUpdate("retry")} oncontinue={continueAfterFailure}
  onhidden={() => { if (!cover) { coverOnScreen = false; coverBoot = false; } }} />
{#if startRead}<ReviewAhead count={presented?.globalCounts?.review ?? null} />{/if}
<LinkHover />
<SignInSheetHost />
<ConnectSheet />
<CloudSetupSheet />
<CommandMenu place={route.name === "review" ? "review" : settingsSection !== null ? "settings" : "other"} />
<ShortcutSheet />
<PointWindow people={staffToShow} />
<HeldKeys />
<Tooltip />

<!-- The card sits at the foot of the list, over the bottom card. -->
{#snippet railStatus()}
  <ShellStatus connectionState={$shownConnection} request={$sidebar} ondismiss={sidebar.dismiss}
    attempt={updates.data?.attempt?.attempt_id} actionError={updateError}
    oninstall={openUpdate}
    onretry={retryFromCard} />
{/snippet}

{#snippet destinationPane(settled: Snippet)}
  {#key route.key}
    <div class="destination-pane" class:destination-pane--settings={route.name === "settings"}
      class:destination-pane--document={!["review", "preview", "what-has-changed"].includes(route.name) && !memorySetupOpen && !storyOpen}>
      {#snippet selectedRoute()}
        {#if route.name === "review"}
          {#await reviewView() then view}<view.default selection={reviewSelection} file={parseReviewAddress(route.hash)} request={reviewRequest} onTicket={(id) => reviewTicket = id} />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name === "settings" && !(route.params.section === "self-improving" && !$selfImprovingStaffIsShown)}
          <!-- A phone's first Settings screen is the section list; the wide layout opens it in the sidebar. -->
          {#if !wideLayout.current && route.params.chosen !== "true"}<SettingsSectionList section={null} page />
          {:else}{#await settingsView() then view}<view.default {settled} section={route.params.section as SettingsSection} detail={route.params.detail ?? null} />{:catch error}<ErrorLine {error} />{/await}{/if}
        {:else if route.name === "what-has-changed"}
          {#await changesView() then view}<view.default />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name === "preview"}
          {#await previewView() then view}<view.default />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name !== "settings" || $selfImprovingStaffIsShown === false}<div class="quiet-line">no such screen</div>{/if}
      {/snippet}
      {#if routeModule}<LazyRegion promise={routeModule} shape={routeShape} layout="fill">{@render selectedRoute()}</LazyRegion>{:else}{@render selectedRoute()}{/if}
    </div>
  {/key}
{/snippet}

