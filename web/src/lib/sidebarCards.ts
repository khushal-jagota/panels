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
  /** An offer that waits behind every other card. */
  last?: boolean;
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
    case "offer": return card.last ? 8 : 7;
  }
}

export function sidebarQueue(storage: Pick<Storage, "getItem" | "setItem"> = {
  getItem(key) { try { return localStorage.getItem(key); } catch { return null; } },
  setItem(key, value) { try { localStorage.setItem(key, value); } catch {} },
}) {
  let step: string | null | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let confirmation: string | undefined;
  const finished = new Set<string>();
  const visible = writable<SidebarCard | null>(null);
  let requests: SidebarCard[] = [];

  function show(cards: SidebarCard[]) {
    requests = cards;
    for (const id of finished) {
      if (!cards.some(card => card.id === id && leaves(card))) finished.delete(id);
    }
    const next = cards.filter(card => !finished.has(card.id) &&
      (!isStep(card) || ((step === undefined || step === card.id) && !storage.getItem(dismissedCard(card.id)))))
      .sort((a, b) => priority(a) - priority(b))[0] ?? null;
    if (next && isStep(next)) step = next.id;
    else if (next && next.kind !== "notice" && step === undefined) step = null;
    // A persisted update receipt can end earlier if the app reopened during the hold.
    const done = next && leaves(next) ? next.id : undefined;
    if (done !== confirmation) {
      clearTimeout(timer);
      confirmation = done;
      if (done) timer = setTimeout(() => {
        finished.add(done);
        show(requests);
      }, UPDATE_CONFIRMATION_MS);
    }
    visible.set(next);
  }
  return {
    subscribe: visible.subscribe,
    show,
    dismiss(card: SidebarCard) {
      if (!isStep(card)) return;
      step = null;
      storage.setItem(dismissedCard(card.id), "1");
      show(requests);
    },
    destroy() { clearTimeout(timer); },
  };
}
