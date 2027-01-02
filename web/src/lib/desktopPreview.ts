/** The desktop window (at its own address) cannot read the HTTPS app's history or keys. */
import { appPreview } from "./appPreview";
import { EMPTY_FRAME_STATE, frameBack, frameForward, hearFrame, watchArtifactFrame, type FrameState } from "./pageMove/artifactViewer.svelte";
import { pageSwipeScroll, stepOfKey, type FrameScroll } from "./pageMove/pageSwipe";
import { watchFramePage, type FramePage } from "./framePage";
import { shortcutFor } from "./keyboard/shortcuts";

type PreviewMessage = "back" | "forward" | "close" | "sidebar" | { scroll: FrameScroll } | { href?: string; back: boolean; forward: boolean } | { page: FramePage };

export function hostDesktopPreview(event: MessageEvent): void {
  const port = event.ports[0];
  const preview = appPreview(event.data, location.origin);
  if (!port || !preview) return;
  const send = (message: PreviewMessage) => port.postMessage(message);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
  frame.title = "App preview";
  frame.src = preview.href;
  document.body.append(frame);
  watchFramePage(frame, (page) => send({ page }));
  let state = EMPTY_FRAME_STATE;
  port.onmessage = ({ data }) => {
    if (data === "back") frameBack(frame, state);
    if (data === "forward") frameForward(frame);
  };
  watchArtifactFrame(frame, {
    desktop: true,
    changed(next) {
      state = next;
      send({ href: next.url?.href, back: next.canGoBack, forward: next.canGoForward });
    },
    link(action, url) {
      if (action === "outside") window.open(url.href, "_blank", "noopener");
      else frame.contentWindow?.location.assign(url.href);
    }
  });
  hearFrame(frame, true, (event) => {
    const step = stepOfKey(event, false);
    if (step !== null) send(step < 0 ? "back" : "forward");
    else if (event.key === "Escape") send("close");
    else if (shortcutFor(event) === "sidebar") send("sidebar");
  }, (scroll) => send({ scroll }));
}

export function connectDesktopPreview(frame: HTMLIFrameElement, href: string, controls: {
  changed(state: FrameState): void;
  /** The app can be shown, or could not be loaded. */
  page(page: FramePage): void;
  back(): void;
  forward(): void;
  close(): void;
  sidebar(): void;
}) {
  const { port1, port2 } = new MessageChannel();
  const origin = new URL(href).origin;
  function connect() {
    frame.contentWindow?.postMessage(href, origin, [port2]);
  }
  let reported = false;
  function report(page: FramePage) {
    if (reported) return;
    reported = true;
    controls.page(page);
  }
  frame.addEventListener("load", connect, { once: true });
  port1.onmessage = ({ data }: MessageEvent<PreviewMessage>) => {
    if (data === "back" || data === "forward" || data === "close" || data === "sidebar") {
      controls[data]();
    } else if ("scroll" in data) {
      pageSwipeScroll(data.scroll, frame);
    } else if ("page" in data) {
      report(data.page);
    } else if (data.href) {
      const url = new URL(data.href);
      if (url.origin !== origin) return;
      // A server from before the page report says only that its app has an address.
      report({ state: "ready" });
      controls.changed({ url, lastKnownUrl: url, outside: false, canGoBack: data.back, canGoForward: data.forward });
    }
  };
  return {
    move: (direction: "back" | "forward") => port1.postMessage(direction),
    destroy() {
      frame.removeEventListener("load", connect);
      port1.close();
    }
  };
}
