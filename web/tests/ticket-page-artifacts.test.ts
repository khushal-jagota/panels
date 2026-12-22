import { expect, it, vi } from "vitest";
import { ticketPageArtifactItems } from "../src/lib/artifactStrip";
import { resolveMarkdownHref, targetFromHref, targetFromPreviewHref, previewHashHref, managerFileHref, resolvePreview } from "../src/lib/filePreview";
import { chatMediaPreviewHref } from "../src/lib/chatMediaPreview";
import type { ManagerArtifact } from "../src/lib/types";

it("lists unlinked managed artifacts, folds folders and deduplicates linked targets at every depth", () => {
  const entries: ManagerArtifact[] = [
    {name:"site",opens:"artifacts/site/index.html",modified_at:1,children:[]},
    {name:"notes",opens:null,modified_at:1,children:[{name:"unlinked.md",opens:"artifacts/notes/unlinked.md",modified_at:1,children:[]}]}
  ];
  const items = ticketPageArtifactItems("t_staff000",entries,["plan"],{plan:
    "[site](/files/tickets/t_staff000/artifacts/site/index.html) [note](/files/tickets/t_staff000/artifacts/notes/unlinked.md) [other](/files/tickets/t_guest000/artifacts/result.html) [item](/files/managers/si_parent/artifacts/brief.md)"},null);
  expect(items.map((item)=>item.label)).toEqual(["site","notes","result","brief"]);
  expect(items[0].target).toEqual({kind:"ticket-file",ticketId:"t_staff000",path:"artifacts/site/index.html"});
  expect(items[1].children[0].target).toEqual({kind:"ticket-file",ticketId:"t_staff000",path:"artifacts/notes/unlinked.md"});
  expect(items.at(-1)?.target?.kind).toBe("manager-file");
});

it("keeps legacy linked managed artifacts when optional canonical listing is absent", () => {
  const items = ticketPageArtifactItems("t_staff000",undefined,["plan"],{plan:"[old](/files/tickets/t_staff000/old.md)"},null);
  expect(items).toHaveLength(1);
  expect(items[0].path).toBe("old.md");
});

it("reads back each file address that it writes, and decodes retained Manager addresses", () => {
  const expected = {kind:"manager-file",managerId:"si_existing",path:"artifacts/plan.md"} as const;
  expect(targetFromHref("/files/sprint-items/si_existing/artifacts/plan.md")).toEqual(expected);
  expect(targetFromPreviewHref("#/preview?source=sprint-item&item=si_existing&path=artifacts%2Fplan.md")).toEqual(expected);
  expect(targetFromPreviewHref("#/preview?source=manager&manager=si_existing&path=artifacts%2Fplan.md")).toEqual(expected);
  expect(managerFileHref(expected)).toBe("/files/managers/si_existing/artifacts/plan.md");
  expect(targetFromHref("/files/managers/m_replaced/artifacts/plan.md")).toEqual({...expected,managerId:"m_replaced"});
  expect(previewHashHref(expected)).toBe("#/preview?source=manager&manager=si_existing&path=artifacts%2Fplan.md");
  const sent = {kind:"conversation-file",href:"/api/conversation/conversations/c-1/files/f_1",fileName:"site plan.yaml"} as const;
  expect(targetFromPreviewHref(previewHashHref(sent))).toEqual(sent);
  for (const other of ["https://example.test/a.yaml","/api/tickets","data:text/plain;base64,aGk="])
    expect(targetFromPreviewHref(`#/preview?source=conversation&name=a.txt&href=${encodeURIComponent(other)}`)).toBeNull();
});


it("resolves Markdown links and chat previews on the same Panels server", () => {
  const base = "/files/tickets/t_staff000/artifacts/notes/consequences.md";
  for (const [href, path, kind] of [
    ["implementation-evidence.md", "artifacts/notes/implementation-evidence.md", "markdown"],
    ["merge-result.json", "artifacts/notes/merge-result.json", "text"],
    ["../field%20guide.md", "artifacts/field guide.md", "markdown"]
  ]) {
    const target = targetFromHref(resolveMarkdownHref(href, base));
    expect(target).toEqual({kind:"ticket-file",ticketId:"t_staff000",path});
    expect(resolvePreview(target).kind).toBe(kind);
  }
  expect(resolveMarkdownHref("note.md", "/files/tickets/t_guest000/artifacts/source.md"))
    .toContain("/files/tickets/t_guest000/artifacts/note.md");

  vi.stubGlobal("window", { location: new URL("panels://app/") });
  try {
    const photo = resolveMarkdownHref("raw/sky%20blue.jpg", "/files/chief/notes.md");
    const chief = targetFromHref(photo);
    if (chief.kind !== "chief-file") throw new Error("expected a Chief file");
    expect(targetFromPreviewHref(previewHashHref(chief))).toEqual(chief);
    expect(chatMediaPreviewHref(photo)).toBe("/files/chat-previews/chief/raw/sky%20blue.jpg");
    const file = "/api/conversation/conversations/studio/files/f_photo";
    expect(targetFromHref(file).kind).toBe("conversation-file");
    expect(chatMediaPreviewHref(file)).toBe(file + "/chat-preview");
    expect(chatMediaPreviewHref("panels://other" + file)).toBeNull();
    expect(chatMediaPreviewHref(file + "%2Fextra")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps existing links and anchors unchanged without a relative document destination", () => {
  const base = "/files/tickets/t_staff000/artifacts/source.md";
  for (const href of ["#detail", "/files/tickets/t_guest000/note.md", "https://example.test/note.md", "//example.test/note.md", "mailto:a@example.test"]) {
    expect(resolveMarkdownHref(href, base)).toBe(href);
  }
  expect(resolveMarkdownHref("note.md")).toBe("note.md");
  expect(targetFromHref(resolveMarkdownHref("..%252fsecret.md", base)).kind).toBe("external-link");
});
