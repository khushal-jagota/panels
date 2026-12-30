import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dragGoesToEnd, dragIsSideways } from "../src/lib/phone/drag";
import { pageLevel } from "../src/lib/phone/pageLevel";
import { createPhoneHistory, replaceAddress, type PhoneMove } from "../src/lib/pageMove/phoneHistory";

/** A browser's history: a step back lands later, and a new address cuts what was ahead. */
function browser(first: string) {
  let entries: { hash: string; state: unknown }[] = [{ hash: first, state: null }];
  let index = 0;
  let arrived = () => {};
  const add = (hash: string, state: unknown) => { entries = [...entries.slice(0, index + 1), { hash, state }]; index += 1; };
  const step = (by: number) => setTimeout(() => { if (entries[index + by]) { index += by; arrived(); } }, 5);
  const view = {
    history: {
      get state() { return entries[index].state; },
      get length() { return entries.length; },
      pushState: (state: unknown) => add(entries[index].hash, state),
      replaceState: (state: unknown) => { entries[index].state = state; },
      back: () => { step(-1); },
    },
    location: {
      get hash() { return entries[index].hash; },
      set hash(hash: string) { add(hash, null); arrived(); },
      replace: (hash: string) => { entries[index] = { hash, state: null }; setTimeout(() => arrived()); },
    },
  };
  return { view, step, hears: (listener: () => void) => { arrived = listener; }, hashes: () => entries.map(({ hash }) => hash) };
}

function phone(first = "#/review") {
  const web = browser(first);
  const moves: PhoneMove[] = [];
  const open = () => createPhoneHistory(web.view, (move) => moves.push(move));
  let travel = open();
  web.hears(() => travel.look(true));
  const settled = () => vi.advanceTimersByTime(50);
  return { ...web, moves, settled, get travel() { return travel; }, reload: () => { travel = open(); settled(); },
    where: () => `${web.view.location.hash} ${travel.at.layer ?? "page"}` };
}

const MANAGER = "#/workspace/manager/i_1", TICKET = "#/workspace/manager/i_1/t_1", BOSS = "#/workspace/chief-of-staff";

describe("a phone's way through the pages", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // Risk: Back leaves the app, or shows the sidebar or a layer again after the reader left it.
  it("groups an initial conversation but honors a later press and releases a dropped Back", () => {
    const web = browser(TICKET);
    const moves: PhoneMove[] = [];
    const dropped = vi.fn();
    const travel = createPhoneHistory(web.view, move => moves.push(move), dropped);
    web.hears(() => travel.look());
    travel.open("conversation", true);
    expect(moves.at(-1)?.slides).toBe(false);
    travel.close("conversation");
    vi.advanceTimersByTime(10);
    travel.open("conversation");
    expect(moves.at(-1)?.slides).toBe(true);
    web.view.history.back = () => {};
    travel.close("conversation");
    travel.open("sheet");
    vi.advanceTimersByTime(1001);
    expect(dropped).toHaveBeenCalledOnce();
    expect(travel.at.layer).toBe("sheet");
    travel.end();
  });

  it("gives the sidebar one entry, which the chosen page takes", () => {
    const app = phone();
    app.travel.open("sidebar");
    expect(app.where()).toBe("#/review sidebar");
    app.travel.choose(MANAGER);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} page`);
    expect(app.hashes()).toEqual(["#/review", MANAGER]);

    // The page that is already open: the sidebar only closes.
    app.travel.open("sidebar");
    app.travel.choose(MANAGER);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} page`);

    // A press on a notification while the sidebar is open: Back goes to the page, not to the sidebar.
    app.travel.open("sidebar");
    app.view.location.hash = TICKET;
    expect(app.where()).toBe(`${TICKET} page`);
    app.step(-1);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} page`);
  });

  it("closes a conversation or the sidebar with Back, and opens it again with Forward or a reload", () => {
    for (const layer of ["sidebar", "conversation"] as const) {
      const app = phone(MANAGER);
      app.travel.open(layer);
      app.reload();
      expect(app.where()).toBe(`${MANAGER} ${layer}`);
      app.step(-1);
      app.settled();
      expect(app.where()).toBe(`${MANAGER} page`);
      app.step(1);
      app.settled();
      expect(app.where()).toBe(`${MANAGER} ${layer}`);
      expect(app.moves.at(-1)).toMatchObject({ kind: "in", returns: true });
    }
    // A sheet covers what is open. Back closes only the sheet, and no step brings it back.
    const covered = phone(MANAGER);
    for (const layer of ["file", "conversation", "sheet"] as const) covered.travel.open(layer);
    expect(covered.moves.at(-1)?.covers).toBe(true);
    for (const [step, place] of [[-1, "conversation"], [1, "conversation"], [-1, "file"], [-1, "page"]] as const) {
      covered.step(step);
      covered.settled();
      expect(covered.where()).toBe(`${MANAGER} ${place}`);
    }
    covered.travel.open("sheet");
    covered.reload();
    expect(covered.where()).toBe(`${MANAGER} page`);
    // The sheet asked to delete the page under it.
    covered.travel.open("sheet");
    covered.travel.replacePage("#/workspace/chief");
    covered.settled();
    expect(covered.where()).toBe("#/workspace/chief page");
    // The file stays under a conversation that opens over it. After a reload it is gone.
    const app = phone(MANAGER);
    app.travel.open("file");
    app.travel.open("conversation");
    expect(app.moves.at(-1)?.covers).toBe(true);
    app.step(-1);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} file`);
    app.travel.open("conversation");
    app.reload();
    app.step(-1);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} page`);
  });

  it("goes out to the page before, or to the parent of a page with nothing behind it", () => {
    const app = phone(TICKET);
    app.travel.out(MANAGER, false);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} page`);
    expect(app.moves.at(-1)?.kind).toBe("out");
    expect(app.hashes()).toEqual([MANAGER]);

    app.view.location.hash = TICKET;
    app.travel.out(BOSS, false);
    app.settled();
    expect(app.where()).toBe(`${MANAGER} page`);

    // A button that names its page goes there, also from a page that came from somewhere else.
    app.view.location.hash = "#/settings/usage";
    app.travel.out("#/settings", true);
    app.settled();
    expect(app.where()).toBe("#/settings page");
  });

  it("waits for a step that is on its way, and keeps the stamp of an address that is corrected", () => {
    const app = phone(MANAGER);
    app.travel.open("conversation");
    app.travel.close("conversation");
    app.travel.open("sidebar");
    app.settled();
    expect(app.where()).toBe(`${MANAGER} sidebar`);
    expect(app.travel.at.n).toBe(1);
    app.travel.close("sidebar");
    app.settled();
    replaceAddress(BOSS, app.view);
    app.settled();
    expect(app.travel.at).toMatchObject({ n: 0, hash: BOSS });
    expect(app.moves.at(-1)?.kind).toBe("same");
  });

  it("does not move a page that the browser has moved, but moves for its own buttons", () => {
    const app = phone(MANAGER);
    app.travel.open("conversation");
    app.step(-1);
    app.settled();
    expect(app.moves.at(-1)?.slides).toBe(false);
    app.travel.open("conversation");
    app.travel.close("conversation");
    app.settled();
    expect(app.moves.at(-1)?.slides).toBe(true);
  });
});

it("knows the root pages, and the parent of every other page", () => {
  const parent = (hash: string) => pageLevel(hash, (id) => id === "t_2" ? "i_2" : null).parent;
  for (const root of ["#/review", BOSS, MANAGER, "#/settings"]) expect(parent(root)).toBeNull();
  expect(parent(TICKET)).toBe(MANAGER);
  expect(parent("#/workspace/t_2")).toBe("#/workspace/manager/i_2");
  expect(parent("#/workspace/t_3")).toBe(BOSS);
  expect(parent("#/settings/workers")).toBe("#/settings");
  expect(parent("#/settings/workers/coding")).toBe("#/settings/workers");
  expect(parent("#/settings/usage/cost")).toBe("#/settings");
  expect(parent("#/workspace/t_00000001?source=ticket&ticket=t_00000001&path=artifacts%2Freport.html")).toBe("#/workspace/t_00000001");
});

it("lets a fast finger decide by its direction, a slow one by the nearer side, and leaves a scroll alone", () => {
  expect([dragGoesToEnd(0.1, 0.31), dragGoesToEnd(0.9, -0.31), dragGoesToEnd(0.6, 0.1), dragGoesToEnd(0.4, 0.1)]).toEqual([true, false, true, false]);
  // Skip takes 30% of the width, and not half.
  expect([dragGoesToEnd(0.71, 0, 0.7), dragGoesToEnd(0.69, 0, 0.7)]).toEqual([true, false]);
  expect([dragIsSideways(5, 2), dragIsSideways(12, 4), dragIsSideways(8, 9)]).toEqual([null, true, false]);
});
