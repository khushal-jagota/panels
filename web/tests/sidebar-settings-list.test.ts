// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { expect, it } from "vitest";
import StageBottomCard from "../src/components/stage/StageBottomCard.svelte";
import { rememberPlace } from "../src/lib/pageMove/returnPlace";

it("closes and opens the Settings list on a Settings page without leaving the page", () => {
  rememberPlace("#/workspace/manager/m_before");
  window.location.hash = "#/settings/appearance";
  const card = mount(StageBottomCard, { target: document.body, props: {
    place: "#/settings/appearance", reviewCount: 0, onReview: false, selectReview: () => {}, settingsSection: "appearance",
    pages: { mail: "#/mail", customers: "#/customers", docs: "#/docs", calendar: "#/calendar" },
  } });
  flushSync();
  expect(Array.from(document.querySelectorAll("[data-stage-place]"), node => node.getAttribute("aria-label"))).toEqual(["Customers", "Calendar", "Docs and files", "Mail", "More"]);
  const icon = document.querySelector<HTMLButtonElement>('[data-stage-place="settings"]')!;
  const press = () => { icon.click(); flushSync(); return [icon.getAttribute("aria-expanded"), window.location.hash]; };
  expect(icon.getAttribute("aria-expanded")).toBe("true");
  expect(press()).toEqual(["false", "#/settings/appearance"]);
  expect(press()).toEqual(["true", "#/settings/appearance"]);
  void unmount(card);
});
