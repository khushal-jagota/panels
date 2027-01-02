import { writable } from "svelte/store";
import { UPDATE_CONFIRMATION_MS } from "./updates/config";

/** The felt pictures in assets/sidebar-cards, each named by its use. */
export type SidebarPicture =
  | "cant-reach" | "back-again" | "update" | "add-iphone" | "iphone-added"
  | "another-computer" | "notifications" | "old-iphone" | "stickers"
  | "connection-stopped" | "connections-stopped" | "self-improving"
  | "wrap" | "wrapped" | "point";
export const pictureUrl = (picture: SidebarPicture) => `/assets/sidebar-cards/${picture}.webp`;

export type SidebarCard = {
  id: string;
  kind: "problem" | "version" | "step" | "cleanup" | "offer" | "notice" | "news";
  size: "large" | "medium" | "slim";
  picture?: SidebarPicture;
  /** A picture that the release brings, in place of one of ours. */
  pictureAddress?: string;
  title: string;
  line?: string;
  action?: string;
  press?: () => void;
  /** Puts a cross on the card. The card stays until it is pressed or closed. */
  close?: () => void;
  running?: string;
  /** With an action, the card still leads somewhere after it is done. */
  done?: { title: string; line?: string; picture?: SidebarPicture; action?: string };
  /** `sending`: the connection is back and saved work is on its way. */
  phase?: "rest" | "running" | "sending" | "done";
  otherDevice?: boolean;
  /** The same offer can have a new dismissal id each month. */
  rotationKey?: string;
  statusAction?: "install" | "refresh" | "retry" | "reconnect" | "retry_machines";
  health?: string;
};

/** A person closed this step or offer on this device, or does not need it anymore. */
export const dismissedCard = (id: string) => "sidebar.dismissed." + id;

export const sidebarRequests = writable<Record<string, SidebarCard>>({});

/** A finished card leaves by itself, unless it still leads somewhere. */
const leaves = (card: SidebarCard) => card.phase === "done" && !card.done?.action;

export function isStep(card: SidebarCard) {
  return card.kind === "step" || card.kind === "cleanup" || card.kind === "offer";
}

function priority(card: SidebarCard) {
  if (card.phase === "done") return 2;
  switch (card.kind) {
    case "problem": return 0;
    case "version": return 1;
    case "news": return 2;
    case "notice": return 3;
    case "step": return card.otherDevice ? 5 : 4;
    case "cleanup": return 6;
    case "offer": return card.phase === "running" ? 7 : 8;
  }
}

export function sidebarQueue(storage: Pick<Storage, "getItem" | "setItem"> = {
  getItem(key) { try { return localStorage.getItem(key); } catch { return null; } },
  setItem(key, value) { try { localStorage.setItem(key, value); } catch {} },
}) {
  // Undefined leaves the visit open. Null means the visit already had its turn.
  let step: string | null | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let confirmation: string | undefined;
  const finished = new Set<string>();
  const visible = writable<SidebarCard | null>(null);
  let requests: SidebarCard[] = [];

  let lastActivity = Date.now();
  let visitDay = new Date(lastActivity).toDateString();
  let choosing = false;
  // A null answer from the home gives this turn to a device offer.
  let story: SidebarCard | null | undefined;
  let ready = false;
  let chooseStory: ((hasOffer: boolean) => Promise<SidebarCard | null>) | undefined;
  const lastOffer = "sidebar.lastOffer";
  const key = (card: SidebarCard) => card.rotationKey ?? card.id;

  function render() {
    const cards = requests;
    for (const id of finished) {
      if (!cards.some(card => card.id === id && leaves(card))) finished.delete(id);
    }
    const available = cards.filter(card => !finished.has(card.id) &&
      (!isStep(card) || !storage.getItem(dismissedCard(card.id))));
    const urgent = (card: SidebarCard) => card.phase === "running" || card.phase === "done";
    const first = available.filter(card => !isStep(card) || urgent(card) ||
      (card.kind !== "offer" && step === undefined) || card.id === step)
      .sort((a, b) => priority(a) - priority(b))[0];
    let next: SidebarCard | null = first ?? null;
    if (!next && story && step === story.id && ready) next = story;
    if (!next && ready && step === undefined && !choosing) {
      const offers = available.filter(card => card.kind === "offer")
        .sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
      if (chooseStory && story === undefined) {
        choosing = true;
        void chooseStory(offers.length > 0).catch(error => {
          console.warn("Cannot read the sidebar stories", error);
          return null;
        }).then(chosen => {
          choosing = false;
          story = chosen;
          if (story) step = story.id;
          render();
        });
      } else if (offers.length) {
        const last = storage.getItem(lastOffer) ?? "";
        next = offers.find(card => key(card) > last) ?? offers[0];
        storage.setItem(lastOffer, key(next));
      }
    }
    // A resumed job keeps its retry action. Interrupting work must not replace an earlier choice.
    if (next && isStep(next) && (!urgent(next) || step === undefined)) step = next.id;
    else if (next && next.kind !== "notice" && step === undefined && !choosing) step = null;
    // A persisted update receipt can end earlier if the app reopened during the hold.
    const done = next && leaves(next) ? next.id : undefined;
    if (done !== confirmation) {
      clearTimeout(timer);
      confirmation = done;
      if (done) timer = setTimeout(() => {
        finished.add(done);
        render();
      }, UPDATE_CONFIRMATION_MS);
    }
    visible.set(next);
  }
  // A clock change alone must never swap the card. Wait for a return on a later day.
  function activity(returned: boolean, onCard: () => boolean) {
    const now = Date.now();
    const idle = now - lastActivity >= 30 * 60_000;
    lastActivity = now;
    if ((!returned && !idle) || choosing) return;
    const day = new Date(now).toDateString();
    if (day === visitDay || onCard()) return;
    visitDay = day;
    step = undefined;
    story = undefined;
    render();
  }

  return {
    subscribe: visible.subscribe,
    activity,
    show(cards: SidebarCard[], canOffer = true, turn?: typeof chooseStory) {
      requests = cards;
      ready = canOffer;
      chooseStory = turn;
      render();
    },
    dismiss(card: SidebarCard) {
      if (!isStep(card)) return;
      visitDay = new Date().toDateString();
      step = null;
      storage.setItem(dismissedCard(card.id), "1");
      render();
    },
    destroy() { clearTimeout(timer); },
  };
}
