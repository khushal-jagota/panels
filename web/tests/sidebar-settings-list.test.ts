// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it } from "vitest";
import StageBottomCard from "../src/components/stage/StageBottomCard.svelte";
import { rememberPlace } from "../src/lib/settings/returnPlace";

it("closes and opens the Settings list on a Settings page without leaving the page", () => {
  rememberPlace("#/workspace/manager/m_before");
  window.location.hash = "#/settings/appearance";
  const card = mount(StageBottomCard, { target: document.body, props: {
    place: "#/settings/appearance", reviewCount: 0, onReview: false, selectReview: () => {}, settingsSection: "appearance",
    settledCount: 0, settled: createRawSnippet(() => ({ render: () => "<p></p>" })),
  } });
  flushSync();
  const icon = document.querySelector<HTMLButtonElement>('[data-stage-place="settings"]')!;
  const press = () => { icon.click(); flushSync(); return [icon.getAttribute("aria-expanded"), window.location.hash]; };
  expect(icon.getAttribute("aria-expanded")).toBe("true");
  expect(press()).toEqual(["false", "#/settings/appearance"]);
  expect(press()).toEqual(["true", "#/settings/appearance"]);
  void unmount(card);
});
