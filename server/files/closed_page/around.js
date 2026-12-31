/* Runs in the page around the page of an agent (`index.ts`). It puts the page in its frame, passes
 * the messages between the page and the app, and shows one line if something was left out. */
(() => {
  const root = document.documentElement;
  let frame = document.querySelector("iframe");
  const line = document.querySelector("p");
  const runs = root.hasAttribute("data-runs");
  const text = (id) => document.getElementById(id).textContent;
  const attribute = (value) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

  /** Two different words count as none, because an older page around this one checks only the old name. */
  const wordOf = (data) => {
    const { regularStaff, panels } = data ?? {};
    if (regularStaff === undefined) return panels;
    return panels === undefined || panels === regularStaff ? regularStaff : undefined;
  };
  let height = 0;
  const say_height = () => { if (height) parent.postMessage({ panels: "height", regularStaff: "height", height: height + line.offsetHeight, top: line.offsetHeight }, "*"); };
  const show = (name) => {
    if (line.dataset.says === "run" || line.dataset.says === name) return;
    line.dataset.says = name;
    line.textContent = root.getAttribute(`data-${name}`);
    line.hidden = false;
    say_height();
  };

  // A page can end itself: it goes to another address, and the browser shows an error in its place.
  // Then it opens one time more, without its scripts.
  let moved = false;
  let here = false;
  let last;
  frame.addEventListener("load", () => {
    // The script in the page says at its load that the page is there. An error page says nothing.
    setTimeout(() => {
      if (here || moved || !last) { here = false; return; }
      moved = true;
      show("left-out");
      // A new frame, so that nothing of the page before can speak in its name.
      frame.removeAttribute("srcdoc");
      const next = frame.cloneNode();
      frame.replaceWith(next);
      frame = next;
      parent.postMessage({ panels: "again", regularStaff: "again" }, "*");
      open(last);
    }, 300);
  });
  const open = ({ attributes = "", styles = "", inside = "", html }) => {
    last = { attributes, styles, inside, html };
    const start = `<!doctype html><html${attributes} data-regular-staff-closed data-panels-closed><meta charset="utf-8"><meta name="viewport" content="width=device-width">${styles}<script>${text("ours")}<\/script>${inside}`;
    frame.srcdoc = runs && !moved ? start + html
      : `${start}<body data-page="${attribute(html)}"><script>${text("without-scripts")}<\/script>`;
  };

  let waits = frame.dataset.html === undefined;
  addEventListener("message", ({ source, data, ports }) => {
    const about = wordOf(data);
    if (!about) return;
    if (source === frame.contentWindow) {
      if (about === "here") { here = true; return; }
      if (about === "left-out") return show("left-out");
      if (about === "has-scripts") return moved || show("run");
      if (["closed", "waits", "again"].includes(about)) return;
      if (about === "height") {
        height = Number(data.height) || 0;
        return say_height();
      }
      parent.postMessage(data, "*", [...ports]);
    } else if (source === parent && parent !== window) {
      if (about === "font") document.fonts.add(new FontFace("Inter", data.bytes, { weight: "100 900" }));
      if (about !== "page") return frame.contentWindow.postMessage(data, "*");
      if (!waits) return;
      waits = false;
      open(data);
    }
  });
  // This goes first, before the page is in its frame.
  parent.postMessage({ panels: "closed", regularStaff: "closed" }, "*");
  if (root.hasAttribute("data-misses")) show("left-out");
  if (waits) return parent.postMessage({ panels: "waits", regularStaff: "waits" }, "*");
  open({ attributes: ` data-regular-staff-file="${attribute(root.dataset.home)}"`, styles: text("look"), html: frame.dataset.html });
  delete frame.dataset.html;
})();
