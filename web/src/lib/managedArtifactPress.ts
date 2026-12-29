import { managedFileTargetFromLinkHref } from "./artifactStrip";
import { resolvePreview, targetFromPreviewHref, type ViewerTarget } from "./filePreview";
import { isPlainLinkClick, type ClickedLink, type LinkClick } from "./linkClick";
import { appPreview, regularStaffOrigin } from "./appPreview";
import { pageOfPress } from "./proposalCard/openPages.svelte";
import { wideLayout, isDesktopWindow } from "./stage/frame.svelte";

export type RegisterManagedArtifactFrame = (frame: HTMLIFrameElement) => () => void;

export type PressedLink = ClickedLink & { isDownload: boolean };

export function artifactForPressedLink(
  link: PressedLink,
  press: LinkClick,
  desktop = false,
  previewOrigin = ""
): ViewerTarget | null {
  if (link.isDownload) return null;
  if (desktop ? press.button !== undefined && press.button !== 0 : !isPlainLinkClick({ href: link.href }, press)) return null;
  // Markdown gives every absolute web address target="_blank", yet a normal press on a published
  // preview stays in Regular Staff; an explicit new-tab gesture wins.
  const preview = appPreview(link.href, previewOrigin);
  if (preview) return preview;
  if (!desktop && link.target) return null;
  const explicit = targetFromPreviewHref(link.href);
  if (explicit) return explicit;
  const managed = managedFileTargetFromLinkHref(link.href);
  if (!managed || resolvePreview(managed).kind === "download") return null;
  return managed;
}

export function artifactForPressOnThePage(event: MouseEvent): ViewerTarget | null {
  if (event.defaultPrevented) return null;
  const page = pageOfPress(event);
  if (page) return page;
  const anchor = (event.target as Element | null)?.closest?.("a[href]");
  if (!anchor) return null;
  return artifactForPressedLink(
    {
      href: anchor.getAttribute("href"),
      target: anchor.getAttribute("target"),
      isDownload: anchor.hasAttribute("download")
    },
    event,
    isDesktopWindow(),
    wideLayout.current ? regularStaffOrigin() : ""
  );
}

export function artifactOriginOfPress(event: MouseEvent): string | null {
  const target = event.target as Element | null;
  return target?.closest?.("[data-artifact-origin]")?.getAttribute("data-artifact-origin") ?? null;
}
