/* Runs in the sealed final page of Review, after insideFrame.js and before the HTML of The Boss. It
 * gives the page its live facts, and says where the message box stands and how high the page is. */
(() => {
  const LABELS = { "review-new": "Review new", "review-skipped": "Review skipped" };
  const BUTTONS = Object.keys(LABELS);
  /** A page can draw its buttons after its first facts. */
  const CHECK_MS = 600;
  const { apply } = Reflect;
  const keyOf = Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, "key").get;
  const send = (message) => parent.postMessage(message, "*");

  // The page has no other way to press a key of Review, as in insideFrame.js.
  const keys = new MessageChannel();
  const sayKey = keys.port1.postMessage.bind(keys.port1);
  parent.postMessage({ panels: "keys" }, "*", [keys.port2]);
  addEventListener("keydown", (event) => {
    if (!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.composedPath()[0].matches?.("input,textarea,select,[contenteditable]")) return;
    const key = apply(keyOf, event, []).toLowerCase();
    if (key === "n" && !event.shiftKey) sayKey("reviewNew");
    if (key === "s" && event.shiftKey) sayKey("reviewSkipped");
  }, true);

  const named = (name) => document.querySelectorAll(`[data-panels="${name}"]`);
  const text = (name, value) => { for (const one of document.querySelectorAll(`[data-panels-text="${name}"]`)) one.textContent = value; };
  let checking;
  function check() {
    clearTimeout(checking);
    checking = setTimeout(() => grown || send({ panels: "missing", names: BUTTONS.filter((name) => ![...named(name)].some((one) => stands(name, one))) }), CHECK_MS);
  }
  /** What Regular Staff says about the size of each chart. The page can draw its places again at any time. */
  const sizes = new Map();
  const places = () => [...document.querySelectorAll('[data-panels="chart"],[data-panels="figure"]')];
  function keep(place) {
    const figure = place.dataset.panels === "figure";
    // A figure stands on the line of the words around it, and an empty place has no line.
    if (figure && !place.firstChild) place.append("\u200b");
    const size = sizes.get(place.dataset.chart);
    if (!size) return;
    const [name, value] = figure ? ["width", `${size.width}px`] : ["min-height", `${size.height}px`];
    if (place.style.getPropertyValue(name) !== value) place.style.setProperty(name, value, "important");
  }
  let faces = new Map();
  addEventListener("message", ({ source, data }) => {
    if (source !== parent) return;
    if (data?.panels === "theme") ask();
    if (data?.panels === "message") grow(data.height, data.above);
    if (data?.panels === "chart") {
      sizes.set(data.id, data);
      ask();
      // A check while the page still gets its fit would miss a button.
      check();
    }
    if (data?.panels !== "facts") return;
    // Only changed pictures cross the frame. The page always gets the full staff list.
    const staff = data.facts.staff.map(one => ({ ...one, face: one.face ?? faces.get(one.id) ?? "" }));
    const facts = { ...data.facts, staff };
    faces = new Map(facts.staff.map(({ id, face }) => [id, face]));
    for (const name of ["new", "skipped", "total", "working"]) text(name, facts[name]);
    for (const one of named("review-new")) one.disabled = !facts.new;
    for (const one of named("review-skipped")) one.disabled = !facts.skipped;
    dispatchEvent(new CustomEvent("review", { detail: facts }));
    ask();
    check();
  });
  /** A person can see the button, press it and read what it does. */
  function stands(name, button) {
    const { left, top, right, bottom } = button.getBoundingClientRect();
    if (left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1) return false;
    if (!button.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const over = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return button.contains(over) && button.innerText.replace(/\s+/g, " ").toLowerCase().includes(LABELS[name].toLowerCase());
  }

  /** The height that the page needs. A body as high as its window cannot say it, and a row in it can
   *  be lower than its content. */
  function needed() {
    const root = document.documentElement;
    root.dataset.measured = "";
    const height = Math.max(document.body.scrollHeight, document.body.getBoundingClientRect().height, root.scrollHeight === innerHeight ? 0 : root.scrollHeight);
    delete root.dataset.measured;
    return height;
  }

  /** The place of the message box before it grew for a longer text. */
  let line = 0;
  let grown = false;
  let originalMargin;
  function grow(height, above) {
    const [box] = named("message");
    if (!box) return;
    // Reserve room outside the painted box so only the draft grows its background.
    if (above || originalMargin !== undefined) {
      originalMargin ??= box.style.marginTop;
      box.style.marginTop = originalMargin;
      if (above) box.style.marginTop = `${parseFloat(getComputedStyle(box).marginTop) + above}px`;
    }
    const more = height > line + 1;
    if (more) box.style.setProperty("min-height", `${height}px`, "important");
    else if (grown) box.style.removeProperty("min-height");
    grown = more;
    ask();
  }
  let asked = false;
  let last = "";
  function ask() {
    if (asked || !document.body) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      const [box] = named("message");
      let message = null;
      if (box) {
        const { left, top, width, height } = box.getBoundingClientRect();
        const { color, fontFamily, fontSize } = getComputedStyle(box);
        if (!grown) line = height;
        message = { line, left, top, width, height, color, fontFamily, fontSize };
      }
      const all = places();
      // One place moves the next, so all of them get their size before the first is read.
      all.forEach(keep);
      const charts = all.flatMap((place) => {
        const { left, top, width, height } = place.getBoundingClientRect();
        const style = getComputedStyle(place);
        // chartPlaces.ts reads these in the same order.
        const look = [style.color, style.fontFamily, style.fontSize, style.fontStyle, style.fontWeight, style.letterSpacing];
        return width && height || place.checkVisibility() ? [{ id: place.dataset.chart, figure: place.dataset.panels === "figure", left, top, width, height, look }] : [];
      });
      const layout = { panels: "layout", window: innerHeight, height: needed(), message, charts, fonts: document.fonts.size };
      const now = JSON.stringify(layout);
      if (now === last) return;
      send({ ...layout, first: !last });
      last = now;
    });
  }
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(ask).observe(document.body);
    new MutationObserver(ask).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    ask();
  });
  for (const type of ["load", "resize", "transitionend", "animationend"]) addEventListener(type, ask, true);
})();
