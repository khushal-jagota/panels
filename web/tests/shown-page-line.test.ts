// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { mount, unmount } from "svelte";
import ProposalCard from "../src/components/proposalCard/ProposalCard.svelte";
import MarkdownBlock from "../src/components/MarkdownBlock.svelte";
import { card_of_text } from "../../server/tickets/logic/proposal_parts/contracts.ts";

// Risk: the image line of a page shows as a broken picture in a message, or a page of a proposal
// that stands in a sentence or a list does not show. The server tests see the text only.
it("opens a page from a message, and shows it live in a sentence and a list of a proposal", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  const page = "/files/tickets/t_abc12345/artifacts/page.html";
  const kept = "/files/tickets/t_abc12345/filed/f_1/page.html";
  const chat = document.createElement("div");
  chat.className = "chat-thread";
  document.body.append(chat);
  const shown = [
    mount(MarkdownBlock, { target: chat, props: { text: `See ![The page](${page}).\n\n- ![](${page})\n\n![Old](artifacts/old.png)` } }),
    mount(ProposalCard, { target: document.body, props: { card: card_of_text(`See ![One](${kept}).\n\n- ![Two](${kept})`) } })
  ];
  try {
    await vi.waitFor(() => expect(document.querySelectorAll("[data-live-page]")).toHaveLength(2));
    const links = [...chat.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.map((link) => link.textContent)).toEqual(["The page", "page.html"]);
    expect(links[0]!.getAttribute("href")).toContain("page.html");
    // Older proposals name a picture without its full address.
    expect(chat.querySelectorAll('[data-file-preview-kind="image"]')).toHaveLength(1);
    expect(document.querySelector("img")).toBeNull();
    expect(chat.querySelector("[data-live-page]")).toBeNull();
  } finally {
    await Promise.all(shown.map((one) => unmount(one)));
    vi.unstubAllGlobals();
  }
});
